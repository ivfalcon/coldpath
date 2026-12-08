import path from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

import {
  DEFAULT_DB_PATH,
  DEFAULT_HOST,
  DEFAULT_PORT,
} from '../collector/defaults.ts';
import type { CorsOriginOption } from '../collector/security.ts';
import type { Collector, CollectorOptions } from '../collector/server.ts';
import { DEFAULT_MANIFEST_PATH } from '../core/manifest.ts';
import {
  startManifestWatcher,
  type ManifestWatcher,
} from './manifest-watcher.ts';

export type CliMode = 'dev' | 'serve';

export type CliCommand =
  | { readonly kind: 'help'; readonly text: string }
  | {
      readonly kind: 'run';
      readonly mode: CliMode;
      readonly collectorOptions: CollectorOptions;
      readonly manifestPath?: string;
      readonly warnUnauthenticatedPublic: boolean;
    };

export type ParseCliResult =
  | { readonly ok: true; readonly command: CliCommand }
  | { readonly ok: false; readonly message: string };

export interface CliRunOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly debounceMs?: number;
}

export interface CliSession {
  readonly mode: CliMode;
  readonly collector: Collector;
  close(): Promise<void>;
}

export type StartCliResult =
  | { readonly ok: true; readonly kind: 'help'; readonly text: string }
  | {
      readonly ok: true;
      readonly kind: 'running';
      readonly session: CliSession;
    }
  | { readonly ok: false; readonly message: string };

const LOOPBACK_IPV4_PATTERN =
  /^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

const HELP_TEXT = [
  'Usage: coldpath <command> [options]',
  '',
  'Commands:',
  `  coldpath dev     Start local Collector (${DEFAULT_HOST}:${String(DEFAULT_PORT)}), permissive CORS, auto-load & watch Manifest`,
  `  coldpath serve   Start self-hosted Collector (${DEFAULT_HOST}:${String(DEFAULT_PORT)}), COLDPATH_API_KEY auth, explicit CORS`,
  '',
  'Shared options:',
  `  --port <number>       TCP port to bind (default: ${String(DEFAULT_PORT)})`,
  `  --host <address>      Interface host to bind (default: ${DEFAULT_HOST})`,
  `  --db <path>           SQLite database path or :memory: (default: ${DEFAULT_DB_PATH} under --root)`,
  '  --root <dir>          Project root for source file reads (default: current directory)',
  '  -h, --help            Show this help message',
  '',
  'dev options:',
  `  --manifest <path>     Local Manifest JSON path to load & watch (default: ${DEFAULT_MANIFEST_PATH} under --root)`,
  '',
  'serve options:',
  '  --cors-origin <url>   Allowed CORS origin (repeatable, or "*" for any origin)',
  '  --require-flush-auth  Require Bearer COLDPATH_API_KEY on POST /api/flushes',
  '',
  'Environment (serve):',
  '  COLDPATH_API_KEY      Bearer secret protecting /api/manifests, /api/report, and /api/files',
].join('\n');

function isLoopbackHost(host: string): boolean {
  const normalized = host.toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '[::1]' ||
    LOOPBACK_IPV4_PATTERN.test(normalized)
  );
}

function parsePortValue(
  raw: string | undefined,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string } {
  if (raw === undefined) {
    return { ok: true, value: DEFAULT_PORT };
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      message: `--port must be an integer between 0 and 65535, received "${raw}"`,
    };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 65535) {
    return {
      ok: false,
      message: `--port must be an integer between 0 and 65535, received "${raw}"`,
    };
  }
  return { ok: true, value: parsed };
}

function parseNonEmptyFlag(
  name: string,
  raw: string | undefined,
  fallback: string,
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string } {
  if (raw === undefined) {
    return { ok: true, value: fallback };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: `${name} must be a non-empty string` };
  }
  return { ok: true, value: trimmed };
}

function resolveDbPath(rawDb: string, rootDir: string): string {
  if (rawDb === ':memory:') {
    return ':memory:';
  }
  return path.resolve(rootDir, rawDb);
}

function normalizeCorsOrigins(
  rawOrigins: readonly string[] | undefined,
):
  | { readonly ok: true; readonly value: CorsOriginOption }
  | { readonly ok: false; readonly message: string } {
  if (rawOrigins === undefined || rawOrigins.length === 0) {
    return { ok: true, value: false };
  }

  const trimmedOrigins: string[] = [];
  for (const entry of rawOrigins) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) {
      return {
        ok: false,
        message: '--cors-origin must be a non-empty origin string',
      };
    }
    trimmedOrigins.push(trimmed);
  }

  if (trimmedOrigins.length === 1) {
    return { ok: true, value: trimmedOrigins[0] as string };
  }
  if (trimmedOrigins.includes('*')) {
    return {
      ok: false,
      message: '--cors-origin "*" cannot be combined with other origins',
    };
  }
  return { ok: true, value: trimmedOrigins };
}

/**
 * Parses `coldpath` CLI arguments and environment variables into a validated,
 * normalized command ready for `startCli`. Never throws.
 */
export function parseCliArgs(
  argv: readonly string[],
  options?: Pick<CliRunOptions, 'env' | 'cwd'>,
): ParseCliResult {
  const cwd = options?.cwd ?? process.cwd();
  const env = options?.env ?? process.env;

  const firstArg = argv[0];
  if (firstArg === '--help' || firstArg === '-h' || firstArg === 'help') {
    return { ok: true, command: { kind: 'help', text: HELP_TEXT } };
  }

  if (firstArg === undefined) {
    return {
      ok: false,
      message: 'Missing command. Run "coldpath --help" for usage.',
    };
  }

  if (firstArg !== 'dev' && firstArg !== 'serve') {
    return {
      ok: false,
      message: `Unknown command "${firstArg}". Expected "dev" or "serve".`,
    };
  }

  const mode: CliMode = firstArg;
  const subArgv = argv.slice(1);

  const sharedOptionDefs = {
    port: { type: 'string' as const },
    host: { type: 'string' as const },
    db: { type: 'string' as const },
    root: { type: 'string' as const },
    help: { type: 'boolean' as const, short: 'h' },
  };

  const optionConfig: ParseArgsOptionsConfig =
    mode === 'dev'
      ? {
          ...sharedOptionDefs,
          manifest: { type: 'string' },
        }
      : {
          ...sharedOptionDefs,
          'cors-origin': { type: 'string', multiple: true },
          'require-flush-auth': { type: 'boolean' },
        };

  let parsedValues: Record<
    string,
    string | boolean | (string | boolean)[] | undefined
  >;
  let positionals: string[];
  try {
    const parsed = parseArgs({
      args: subArgv,
      allowPositionals: true,
      strict: true,
      options: optionConfig,
    });
    parsedValues = parsed.values;
    positionals = parsed.positionals;
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Invalid CLI arguments',
    };
  }

  if (parsedValues['help'] === true) {
    return { ok: true, command: { kind: 'help', text: HELP_TEXT } };
  }

  if (positionals.length > 0) {
    return {
      ok: false,
      message: `Unexpected positional argument "${positionals[0] as string}"`,
    };
  }

  const portResult = parsePortValue(parsedValues['port'] as string | undefined);
  if (!portResult.ok) {
    return portResult;
  }

  const hostResult = parseNonEmptyFlag(
    '--host',
    parsedValues['host'] as string | undefined,
    DEFAULT_HOST,
  );
  if (!hostResult.ok) {
    return hostResult;
  }

  const rootResult = parseNonEmptyFlag(
    '--root',
    parsedValues['root'] as string | undefined,
    cwd,
  );
  if (!rootResult.ok) {
    return rootResult;
  }
  const rootDir = path.resolve(cwd, rootResult.value);

  const dbResult = parseNonEmptyFlag(
    '--db',
    parsedValues['db'] as string | undefined,
    DEFAULT_DB_PATH,
  );
  if (!dbResult.ok) {
    return dbResult;
  }
  const dbPath = resolveDbPath(dbResult.value, rootDir);

  if (mode === 'dev') {
    const manifestResult = parseNonEmptyFlag(
      '--manifest',
      parsedValues['manifest'] as string | undefined,
      DEFAULT_MANIFEST_PATH,
    );
    if (!manifestResult.ok) {
      return manifestResult;
    }

    return {
      ok: true,
      command: {
        kind: 'run',
        mode: 'dev',
        collectorOptions: {
          host: hostResult.value,
          port: portResult.value,
          rootDir,
          dbPath,
          corsOrigin: true,
        },
        manifestPath: path.resolve(rootDir, manifestResult.value),
        warnUnauthenticatedPublic: !isLoopbackHost(hostResult.value),
      },
    };
  }

  const corsResult = normalizeCorsOrigins(
    parsedValues['cors-origin'] as string[] | undefined,
  );
  if (!corsResult.ok) {
    return corsResult;
  }

  const rawApiKey = env['COLDPATH_API_KEY'];
  if (rawApiKey !== undefined && rawApiKey.trim().length === 0) {
    return {
      ok: false,
      message: 'COLDPATH_API_KEY must be a non-empty string when set',
    };
  }
  const apiKey = rawApiKey;
  const requireFlushAuth = parsedValues['require-flush-auth'] === true;
  if (requireFlushAuth && apiKey === undefined) {
    return {
      ok: false,
      message: '--require-flush-auth requires COLDPATH_API_KEY to be set',
    };
  }

  const collectorOptions: CollectorOptions = {
    host: hostResult.value,
    port: portResult.value,
    rootDir,
    dbPath,
    corsOrigin: corsResult.value,
    requireFlushAuth,
    ...(apiKey !== undefined ? { apiKey } : {}),
  };

  return {
    ok: true,
    command: {
      kind: 'run',
      mode: 'serve',
      collectorOptions,
      warnUnauthenticatedPublic:
        !isLoopbackHost(hostResult.value) && apiKey === undefined,
    },
  };
}

/**
 * Parses CLI arguments, starts the configured Collector (and local Manifest
 * watcher in `dev` mode), and returns a session with symmetric `close()`.
 */
export async function startCli(
  argv: readonly string[],
  options?: CliRunOptions,
): Promise<StartCliResult> {
  const parsed = parseCliArgs(argv, {
    ...(options?.env !== undefined ? { env: options.env } : {}),
    ...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
  });
  if (!parsed.ok) {
    return parsed;
  }

  if (parsed.command.kind === 'help') {
    return { ok: true, kind: 'help', text: parsed.command.text };
  }

  const { mode, collectorOptions, manifestPath, warnUnauthenticatedPublic } =
    parsed.command;
  const stdout =
    options?.stdout ??
    ((line: string) => {
      console.log(line);
    });
  const stderr =
    options?.stderr ??
    ((line: string) => {
      console.error(line);
    });

  let collector: Collector;
  try {
    const { createCollector } = await import('../collector/server.ts');
    collector = await createCollector(collectorOptions);
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error ? error.message : 'Failed to start Collector',
    };
  }

  let watcher: ManifestWatcher | null = null;
  if (manifestPath !== undefined) {
    try {
      watcher = await startManifestWatcher(
        manifestPath,
        (manifest) => collector.ingestManifest(manifest),
        {
          ...(options?.debounceMs !== undefined
            ? { debounceMs: options.debounceMs }
            : {}),
          onIngest: (result) => {
            stdout(
              `[coldpath] Loaded manifest buildId=${result.buildId} (${String(result.probeCount)} probes)`,
            );
          },
          onError: (message) => {
            stderr(`[coldpath] ${message}`);
          },
        },
      );
    } catch (error) {
      await collector.close();
      return {
        ok: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to watch manifest file',
      };
    }
  }

  stdout(`[coldpath] Collector (${mode}) listening at ${collector.url}`);
  if (manifestPath !== undefined) {
    stdout(`[coldpath] Watching manifest at ${manifestPath}`);
  }
  if (warnUnauthenticatedPublic) {
    const boundHost = collectorOptions.host ?? DEFAULT_HOST;
    if (mode === 'dev') {
      stderr(
        `[coldpath] WARNING: Collector (dev) is bound to non-loopback host "${boundHost}" without authentication (coldpath dev does not apply COLDPATH_API_KEY). Bind to 127.0.0.1 or use coldpath serve with COLDPATH_API_KEY.`,
      );
    } else {
      stderr(
        `[coldpath] WARNING: Collector is bound to non-loopback host "${boundHost}" without COLDPATH_API_KEY. Set COLDPATH_API_KEY to protect /api/manifests, /api/report, and /api/files.`,
      );
    }
  }

  let closePromise: Promise<void> | undefined;

  return {
    ok: true,
    kind: 'running',
    session: {
      mode,
      collector,
      close(): Promise<void> {
        if (closePromise !== undefined) {
          return closePromise;
        }
        closePromise = (async () => {
          try {
            if (watcher !== null) {
              await watcher.close();
            }
          } finally {
            await collector.close();
          }
        })();
        return closePromise;
      },
    },
  };
}
