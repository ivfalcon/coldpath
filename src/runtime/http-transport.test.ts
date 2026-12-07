import { afterEach, describe, expect, test, vi } from 'vitest';

import { createHttpTransport, type FlushPayload } from './index.ts';

const ENDPOINT_FIXTURE = 'https://collector.example/api/flush';
const PAYLOAD_FIXTURE: FlushPayload = {
  buildId: 'a1b2c3d4e5f60718',
  bitset: 'AQI',
  tenant: 'acme-corp',
};

describe('createHttpTransport', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('when endpoint is invalid', () => {
    test('should throw RangeError for an empty or whitespace-only endpoint', () => {
      expect(() => createHttpTransport('')).toThrow(RangeError);
      expect(() => createHttpTransport('   ')).toThrow(RangeError);
    });
  });

  describe('when navigator.sendBeacon is available in a browser', () => {
    test('should send a JSON Blob via sendBeacon without calling fetch', async () => {
      const sendBeaconMock = vi.fn<
        (url: string, data: Blob | string) => boolean
      >(() => true);
      const fetchMock = vi.fn();
      vi.stubGlobal('navigator', { sendBeacon: sendBeaconMock });
      vi.stubGlobal('fetch', fetchMock);

      const transport = createHttpTransport(ENDPOINT_FIXTURE);
      await transport(PAYLOAD_FIXTURE);

      expect(sendBeaconMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();

      const firstCall = sendBeaconMock.mock.calls[0];
      expect(firstCall).toBeDefined();
      const [url, body] = firstCall ?? ['', ''];
      expect(url).toBe(ENDPOINT_FIXTURE);
      expect(body).toBeInstanceOf(Blob);
      if (body instanceof Blob) {
        expect(body.type).toBe('application/json');
        expect(await body.text()).toBe(JSON.stringify(PAYLOAD_FIXTURE));
      }
    });

    test('should fall back to fetch with keepalive when sendBeacon returns false', async () => {
      const sendBeaconMock = vi.fn(() => false);
      const fetchMock = vi.fn<
        (url: string, init: RequestInit) => Promise<Response>
      >(() => Promise.resolve(new Response(null, { status: 204 })));
      vi.stubGlobal('navigator', { sendBeacon: sendBeaconMock });
      vi.stubGlobal('fetch', fetchMock);

      const transport = createHttpTransport(ENDPOINT_FIXTURE);
      await transport(PAYLOAD_FIXTURE);

      expect(sendBeaconMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const firstCall = fetchMock.mock.calls[0];
      expect(firstCall).toBeDefined();
      const [url, init] = firstCall ?? ['', {}];
      expect(url).toBe(ENDPOINT_FIXTURE);
      expect(init.method).toBe('POST');
      expect(init.keepalive).toBe(true);
      expect(init.body).toBe(JSON.stringify(PAYLOAD_FIXTURE));
      expect(new Headers(init.headers).get('content-type')).toBe(
        'application/json',
      );
    });

    test('should fall back to fetch with keepalive when sendBeacon throws', async () => {
      const sendBeaconMock = vi.fn(() => {
        throw new TypeError('blocked by CSP');
      });
      const fetchMock = vi.fn(() =>
        Promise.resolve(new Response(null, { status: 200 })),
      );
      vi.stubGlobal('navigator', { sendBeacon: sendBeaconMock });
      vi.stubGlobal('fetch', fetchMock);

      const transport = createHttpTransport(ENDPOINT_FIXTURE);
      await transport(PAYLOAD_FIXTURE);

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    test('should still use sendBeacon when options.headers is an empty object', async () => {
      const sendBeaconMock = vi.fn(() => true);
      const fetchMock = vi.fn();
      vi.stubGlobal('navigator', { sendBeacon: sendBeaconMock });
      vi.stubGlobal('fetch', fetchMock);

      const transport = createHttpTransport(ENDPOINT_FIXTURE, { headers: {} });
      await transport(PAYLOAD_FIXTURE);

      expect(sendBeaconMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('when custom headers are configured', () => {
    test('should bypass sendBeacon and deduplicate Content-Type case-insensitively via Headers', async () => {
      const sendBeaconMock = vi.fn(() => true);
      const fetchMock = vi.fn<
        (url: string, init: RequestInit) => Promise<Response>
      >(() => Promise.resolve(new Response(null, { status: 202 })));
      vi.stubGlobal('navigator', { sendBeacon: sendBeaconMock });
      vi.stubGlobal('fetch', fetchMock);

      const transport = createHttpTransport(ENDPOINT_FIXTURE, {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Authorization: 'Bearer secret_token',
        },
      });
      await transport(PAYLOAD_FIXTURE);

      expect(sendBeaconMock).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const firstCall = fetchMock.mock.calls[0];
      expect(firstCall).toBeDefined();
      const [, init] = firstCall ?? ['', {}];
      const sentHeaders = new Headers(init.headers);
      expect(sentHeaders.get('content-type')).toBe(
        'application/json; charset=utf-8',
      );
      expect(sentHeaders.get('authorization')).toBe('Bearer secret_token');
    });
  });

  describe('when running in Node without navigator.sendBeacon', () => {
    test('should POST the JSON payload via fetch', async () => {
      const fetchMock = vi.fn<
        (url: string, init: RequestInit) => Promise<Response>
      >(() => Promise.resolve(new Response(null, { status: 200 })));
      vi.stubGlobal('navigator', undefined);
      vi.stubGlobal('fetch', fetchMock);

      const transport = createHttpTransport(ENDPOINT_FIXTURE);
      await transport(PAYLOAD_FIXTURE);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const firstCall = fetchMock.mock.calls[0];
      expect(firstCall).toBeDefined();
      const [url, init] = firstCall ?? ['', {}];
      expect(url).toBe(ENDPOINT_FIXTURE);
      expect(init.method).toBe('POST');
      expect(init.keepalive).toBe(true);
      expect(init.body).toBe(JSON.stringify(PAYLOAD_FIXTURE));
    });

    test('should reject when fetch returns a non-OK HTTP status', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve(new Response(null, { status: 503 })),
      );
      vi.stubGlobal('navigator', undefined);
      vi.stubGlobal('fetch', fetchMock);

      const transport = createHttpTransport(ENDPOINT_FIXTURE);

      await expect(transport(PAYLOAD_FIXTURE)).rejects.toThrow('503');
    });
  });
});
