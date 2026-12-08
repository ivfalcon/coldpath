import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export type CorsOriginOption = boolean | string | readonly string[];

export type ReadBodyResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'payload-too-large' | 'read-error' };

export type ReadSourceResult =
  | { readonly ok: true; readonly source: string }
  | { readonly ok: false; readonly reason: 'missing' | 'outside-root' };

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Returns a constant-time Bearer token verifier comparing SHA-256 digests via
 * `crypto.timingSafeEqual` so key length and byte position cannot leak via timing.
 */
export function createApiKeyVerifier(
  apiKey: string,
): (authHeader: string | undefined) => boolean {
  const expectedDigest = sha256Digest(apiKey);
  return (authHeader: string | undefined): boolean => {
    if (authHeader === undefined) {
      return false;
    }
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    const token = match?.[1];
    if (token === undefined || token.length === 0) {
      return false;
    }
    return timingSafeEqual(expectedDigest, sha256Digest(token));
  };
}

export function resolveCorsHeaders(
  requestOrigin: string | undefined,
  corsOrigin: CorsOriginOption,
): Record<string, string> {
  if (corsOrigin === false) {
    return {};
  }
  if (corsOrigin === '*') {
    return { 'access-control-allow-origin': '*' };
  }
  if (requestOrigin === undefined || requestOrigin.length === 0) {
    return {};
  }
  if (corsOrigin === true) {
    return {
      'access-control-allow-origin': requestOrigin,
      vary: 'Origin',
    };
  }
  if (typeof corsOrigin === 'string') {
    return requestOrigin === corsOrigin
      ? { 'access-control-allow-origin': corsOrigin, vary: 'Origin' }
      : {};
  }
  return corsOrigin.includes(requestOrigin)
    ? { 'access-control-allow-origin': requestOrigin, vary: 'Origin' }
    : {};
}

/**
 * Reads an HTTP request body as UTF-8 while enforcing a streaming `maxBytes`
 * ceiling so oversized payloads fail with `413` without buffering unbounded memory.
 */
export function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<ReadBodyResult> {
  return new Promise<ReadBodyResult>((resolvePromise) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (result: ReadBodyResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      resolvePromise(result);
    };

    const onData = (chunk: Buffer | string): void => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      totalBytes += buffer.byteLength;
      if (totalBytes > maxBytes) {
        req.resume();
        finish({ ok: false, reason: 'payload-too-large' });
        return;
      }
      chunks.push(buffer);
    };

    const onEnd = (): void => {
      finish({
        ok: true,
        text: Buffer.concat(chunks, totalBytes).toString('utf8'),
      });
    };

    const onError = (): void => {
      finish({ ok: false, reason: 'read-error' });
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

function isWithinRoot(rootPath: string, targetPath: string): boolean {
  const rel = relative(rootPath, targetPath);
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
}

function isMissingFileError(error: unknown): boolean {
  if (error === null || typeof error !== 'object' || !('code' in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Reads a manifest-listed source file while enforcing both lexical and `realpath`
 * containment inside `rootDir` (blocking path traversal and symlink escapes).
 */
export async function readContainedSourceFile(
  rootDir: string,
  manifestFilePath: string,
): Promise<ReadSourceResult> {
  const resolvedRoot = resolve(rootDir);
  const candidatePath = resolve(resolvedRoot, manifestFilePath);
  if (!isWithinRoot(resolvedRoot, candidatePath)) {
    return { ok: false, reason: 'outside-root' };
  }

  let realRoot: string;
  let realCandidate: string;
  try {
    [realRoot, realCandidate] = await Promise.all([
      realpath(resolvedRoot),
      realpath(candidatePath),
    ]);
  } catch (error) {
    if (isMissingFileError(error)) {
      return { ok: false, reason: 'missing' };
    }
    throw error;
  }

  if (!isWithinRoot(realRoot, realCandidate)) {
    return { ok: false, reason: 'outside-root' };
  }

  try {
    const source = await readFile(realCandidate, 'utf8');
    return { ok: true, source };
  } catch (error) {
    if (isMissingFileError(error)) {
      return { ok: false, reason: 'missing' };
    }
    throw error;
  }
}
