import type { FlushPayload, Transport } from './runtime.ts';

export interface HttpTransportOptions {
  /** Additional HTTP headers; when non-empty, bypasses `sendBeacon` and uses `fetch` with `keepalive`. */
  readonly headers?: Readonly<Record<string, string>>;
}

interface NavigatorWithBeacon {
  readonly sendBeacon?: (url: string, data?: Blob | string | null) => boolean;
}

interface BeaconGlobals {
  readonly navigator?: NavigatorWithBeacon;
}

const JSON_CONTENT_TYPE = 'application/json';

function safeSendBeacon(endpoint: string, body: string): boolean {
  const nav = (globalThis as BeaconGlobals).navigator;
  if (nav === undefined || typeof nav.sendBeacon !== 'function') {
    return false;
  }
  try {
    const payload: Blob | string =
      typeof Blob === 'function'
        ? new Blob([body], { type: JSON_CONTENT_TYPE })
        : body;
    return nav.sendBeacon(endpoint, payload);
  } catch {
    return false;
  }
}

async function sendWithFetch(
  endpoint: string,
  body: string,
  headers: Headers,
): Promise<void> {
  if (typeof fetch !== 'function') {
    return;
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body,
    keepalive: true,
  });
  if (!response.ok) {
    throw new Error(
      `Coldpath flush failed with status ${String(response.status)}`,
    );
  }
}

/**
 * Creates a tree-shakeable HTTP/Beacon `Transport` for `initColdpath`.
 * Uses `navigator.sendBeacon` in browsers when no custom headers are set,
 * falling back to `fetch(..., { method: 'POST', keepalive: true })` in browsers and Node.
 * Throws `RangeError` if `endpoint` is blank.
 */
export function createHttpTransport(
  endpoint: string,
  options?: HttpTransportOptions,
): Transport {
  const trimmedEndpoint = endpoint.trim();
  if (trimmedEndpoint.length === 0) {
    throw new RangeError('endpoint must be a non-empty URL string');
  }

  const headers = new Headers(options?.headers);
  const hasCustomHeaders = [...headers.keys()].length > 0;
  if (!headers.has('content-type')) {
    headers.set('content-type', JSON_CONTENT_TYPE);
  }

  return (payload: FlushPayload): void | Promise<void> => {
    const body = JSON.stringify(payload);
    if (!hasCustomHeaders && safeSendBeacon(trimmedEndpoint, body)) {
      return;
    }
    return sendWithFetch(trimmedEndpoint, body, headers);
  };
}
