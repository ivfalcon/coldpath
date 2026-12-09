import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const CLI_BINARY_PATH = path.resolve(import.meta.dirname, '../../dist/cli.js');

import { afterEach, describe, expect, test } from 'vitest';

import type { CollectorReport } from '../collector/report.ts';
import { instrument } from '../core/instrument.ts';
import { buildManifest, type Manifest } from '../core/manifest.ts';
import { parseCliArgs, startCli, type CliSession } from './cli.ts';

const WORKSPACE_DIR = path.resolve('/tmp/coldpath-cli-workspace');

const activeSessions: CliSession[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (activeSessions.length > 0) {
    const session = activeSessions.pop();
    if (session !== undefined) {
      await session.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function createTempDirFixture(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'coldpath-cli-'));
  tempDirs.push(dir);
  return dir;
}

function createManifestFixture(source: string, buildId: string): Manifest {
  const result = instrument(source, 'src/checkout.ts');
  if (!result.ok) {
    throw new Error('Failed to instrument fixture source');
  }
  return buildManifest(result.value.probes, { buildId });
}

async function waitForCondition(
  check: () => Promise<boolean>,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
  throw new Error(`Condition not met within ${String(timeoutMs)}ms`);
}

describe('parseCliArgs', () => {
  describe('when invoked with --help or no arguments', () => {
    test('should return usage help for --help', () => {
      const result = parseCliArgs(['--help'], { cwd: WORKSPACE_DIR, env: {} });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.command.kind).toBe('help');
        if (result.command.kind === 'help') {
          expect(result.command.text).toContain('coldpath dev');
          expect(result.command.text).toContain('coldpath serve');
        }
      }
    });

    test('should return subcommand help for dev --help and serve -h', () => {
      const devHelp = parseCliArgs(['dev', '--help'], {
        cwd: WORKSPACE_DIR,
        env: {},
      });
      const serveHelp = parseCliArgs(['serve', '-h'], {
        cwd: WORKSPACE_DIR,
        env: {},
      });

      expect(devHelp).toMatchObject({
        ok: true,
        command: { kind: 'help' },
      });
      expect(serveHelp).toMatchObject({
        ok: true,
        command: { kind: 'help' },
      });
    });

    test('should reject missing or unknown subcommand', () => {
      expect(parseCliArgs([], { cwd: WORKSPACE_DIR, env: {} })).toMatchObject({
        ok: false,
      });
      expect(
        parseCliArgs(['inspect'], { cwd: WORKSPACE_DIR, env: {} }),
      ).toMatchObject({
        ok: false,
      });
    });
  });

  describe('when invoked with coldpath dev', () => {
    test('should apply zero-friction local defaults under --root and ignore COLDPATH_API_KEY', () => {
      const result = parseCliArgs(['dev', '--root', 'apps/web'], {
        cwd: WORKSPACE_DIR,
        env: { COLDPATH_API_KEY: 'ignored-in-dev' },
      });

      const expectedRoot = path.resolve(WORKSPACE_DIR, 'apps/web');
      expect(result).toEqual({
        ok: true,
        command: {
          kind: 'run',
          mode: 'dev',
          collectorOptions: {
            host: '127.0.0.1',
            port: 4100,
            rootDir: expectedRoot,
            dbPath: path.join(expectedRoot, '.coldpath/coldpath.sqlite'),
            corsOrigin: true,
          },
          manifestPath: path.join(expectedRoot, '.coldpath/manifest.json'),
          warnUnauthenticatedPublic: false,
        },
      });
    });

    test('should flag non-loopback host warning and preserve :memory: dbPath', () => {
      const result = parseCliArgs(
        [
          'dev',
          '--host',
          '0.0.0.0',
          '--port',
          '4321',
          '--db',
          ':memory:',
          '--manifest',
          'custom/manifest.json',
        ],
        { cwd: WORKSPACE_DIR, env: {} },
      );

      expect(result).toEqual({
        ok: true,
        command: {
          kind: 'run',
          mode: 'dev',
          collectorOptions: {
            host: '0.0.0.0',
            port: 4321,
            rootDir: WORKSPACE_DIR,
            dbPath: ':memory:',
            corsOrigin: true,
          },
          manifestPath: path.join(WORKSPACE_DIR, 'custom/manifest.json'),
          warnUnauthenticatedPublic: true,
        },
      });
    });

    test('should reject serve-only flags on dev', () => {
      const result = parseCliArgs(['dev', '--require-flush-auth'], {
        cwd: WORKSPACE_DIR,
        env: {},
      });

      expect(result.ok).toBe(false);
    });
  });

  describe('when invoked with coldpath serve', () => {
    test('should apply safe loopback defaults and read COLDPATH_API_KEY from env', () => {
      const result = parseCliArgs(
        [
          'serve',
          '--host',
          '0.0.0.0',
          '--port',
          '8080',
          '--cors-origin',
          'https://app.example.com',
          '--cors-origin',
          'https://admin.example.com',
          '--require-flush-auth',
        ],
        {
          cwd: WORKSPACE_DIR,
          env: { COLDPATH_API_KEY: 'prod-secret-token' },
        },
      );

      expect(result).toEqual({
        ok: true,
        command: {
          kind: 'run',
          mode: 'serve',
          collectorOptions: {
            host: '0.0.0.0',
            port: 8080,
            rootDir: WORKSPACE_DIR,
            dbPath: path.join(WORKSPACE_DIR, '.coldpath/coldpath.sqlite'),
            corsOrigin: [
              'https://app.example.com',
              'https://admin.example.com',
            ],
            apiKey: 'prod-secret-token',
            requireFlushAuth: true,
          },
          warnUnauthenticatedPublic: false,
        },
      });
    });

    test('should normalize single --cors-origin "*" to string "*" and warn on non-loopback without key', () => {
      const result = parseCliArgs(
        ['serve', '--host', '0.0.0.0', '--cors-origin', '*'],
        { cwd: WORKSPACE_DIR, env: {} },
      );

      expect(result).toEqual({
        ok: true,
        command: {
          kind: 'run',
          mode: 'serve',
          collectorOptions: {
            host: '0.0.0.0',
            port: 4100,
            rootDir: WORKSPACE_DIR,
            dbPath: path.join(WORKSPACE_DIR, '.coldpath/coldpath.sqlite'),
            corsOrigin: '*',
            requireFlushAuth: false,
          },
          warnUnauthenticatedPublic: true,
        },
      });
    });

    test('should reject invalid port, blank COLDPATH_API_KEY, mixed wildcard CORS, and --require-flush-auth without key', () => {
      expect(
        parseCliArgs(['serve', '--port', '4100abc'], {
          cwd: WORKSPACE_DIR,
          env: {},
        }).ok,
      ).toBe(false);

      expect(
        parseCliArgs(['serve', '--port', '70000'], {
          cwd: WORKSPACE_DIR,
          env: {},
        }).ok,
      ).toBe(false);

      expect(
        parseCliArgs(['serve'], {
          cwd: WORKSPACE_DIR,
          env: { COLDPATH_API_KEY: '   ' },
        }).ok,
      ).toBe(false);

      expect(
        parseCliArgs(['serve', '--require-flush-auth'], {
          cwd: WORKSPACE_DIR,
          env: {},
        }).ok,
      ).toBe(false);

      expect(
        parseCliArgs(
          [
            'serve',
            '--cors-origin',
            '*',
            '--cors-origin',
            'https://app.example.com',
          ],
          { cwd: WORKSPACE_DIR, env: {} },
        ).ok,
      ).toBe(false);
    });
  });
});

describe('startCli', () => {
  describe('when starting coldpath serve', () => {
    test('should enforce COLDPATH_API_KEY and avoid non-loopback warnings on 127.0.0.1', async () => {
      const stdoutLines: string[] = [];
      const stderrLines: string[] = [];

      const started = await startCli(
        ['serve', '--port', '0', '--db', ':memory:'],
        {
          env: { COLDPATH_API_KEY: 'serve-secret-key' },
          stdout: (line) => stdoutLines.push(line),
          stderr: (line) => stderrLines.push(line),
        },
      );

      expect(started.ok).toBe(true);
      if (!started.ok || started.kind !== 'running') {
        throw new Error('Expected running CLI session');
      }
      activeSessions.push(started.session);

      const unauthResponse = await fetch(
        `${started.session.collector.url}/api/report`,
      );
      expect(unauthResponse.status).toBe(401);

      const authResponse = await fetch(
        `${started.session.collector.url}/api/report`,
        {
          headers: { Authorization: 'Bearer serve-secret-key' },
        },
      );
      expect(authResponse.status).toBe(200);
      expect(stderrLines).toEqual([]);
      expect(
        stdoutLines.some((line) => line.includes('http://127.0.0.1:')),
      ).toBe(true);

      await started.session.close();
      await started.session.close();
    });

    test('should log an explicit warning when bound to a non-loopback host without COLDPATH_API_KEY', async () => {
      const stderrLines: string[] = [];

      const started = await startCli(
        ['serve', '--host', '0.0.0.0', '--port', '0', '--db', ':memory:'],
        {
          env: {},
          stdout: () => {},
          stderr: (line) => stderrLines.push(line),
        },
      );

      expect(started.ok).toBe(true);
      if (!started.ok || started.kind !== 'running') {
        throw new Error('Expected running CLI session');
      }
      activeSessions.push(started.session);

      expect(
        stderrLines.some(
          (line) =>
            line.includes('COLDPATH_API_KEY') && line.includes('0.0.0.0'),
        ),
      ).toBe(true);
    });
  });

  describe('when starting coldpath dev', () => {
    test('should ingest an existing local Manifest immediately on startup', async () => {
      const rootDir = await createTempDirFixture();
      const manifestDir = path.join(rootDir, '.coldpath');
      await mkdir(manifestDir, { recursive: true });
      const manifestFixture = createManifestFixture(
        'export function check(a: boolean) { return a ? 1 : 2; }\n',
        'dev-initial-build',
      );
      await writeFile(
        path.join(manifestDir, 'manifest.json'),
        JSON.stringify(manifestFixture),
        'utf8',
      );

      const started = await startCli(
        ['dev', '--root', rootDir, '--port', '0', '--db', ':memory:'],
        {
          env: {},
          stdout: () => {},
          stderr: () => {},
        },
      );

      expect(started.ok).toBe(true);
      if (!started.ok || started.kind !== 'running') {
        throw new Error('Expected running CLI session');
      }
      activeSessions.push(started.session);

      const reportResponse = await fetch(
        `${started.session.collector.url}/api/report`,
      );
      const report = (await reportResponse.json()) as CollectorReport;
      expect(report.buildId).toBe('dev-initial-build');
      expect(report.builds).toMatchObject([
        {
          buildId: 'dev-initial-build',
          probeCount: manifestFixture.probes.length,
        },
      ]);
    });

    test('should tolerate cold-start ENOENT and debounce subsequent Manifest updates', async () => {
      const rootDir = await createTempDirFixture();
      const stdoutLines: string[] = [];

      const started = await startCli(
        ['dev', '--root', rootDir, '--port', '0', '--db', ':memory:'],
        {
          env: {},
          debounceMs: 50,
          stdout: (line) => stdoutLines.push(line),
          stderr: () => {},
        },
      );

      expect(started.ok).toBe(true);
      if (!started.ok || started.kind !== 'running') {
        throw new Error('Expected running CLI session');
      }
      activeSessions.push(started.session);

      const initialReport = (await (
        await fetch(`${started.session.collector.url}/api/report`)
      ).json()) as CollectorReport;
      expect(initialReport.buildId).toBeNull();

      const manifestDir = path.join(rootDir, '.coldpath');
      const manifestPath = path.join(manifestDir, 'manifest.json');
      await mkdir(manifestDir, { recursive: true });

      const firstManifest = createManifestFixture(
        'export function f(x: boolean) { return x ? 1 : 0; }\n',
        'dev',
      );
      const updatedManifest = createManifestFixture(
        'export function f(x: boolean, y: boolean) { return x ? (y ? 2 : 1) : 0; }\n',
        'dev',
      );

      // Write an invalid partial JSON followed rapidly by valid updates to exercise debounce.
      await writeFile(manifestPath, '{"version": 1', 'utf8');
      await writeFile(manifestPath, JSON.stringify(firstManifest), 'utf8');
      await writeFile(manifestPath, JSON.stringify(updatedManifest), 'utf8');

      await waitForCondition(async () => {
        const res = await fetch(`${started.session.collector.url}/api/report`);
        const body = (await res.json()) as CollectorReport;
        return (
          body.buildId === 'dev' &&
          body.builds[0]?.probeCount === updatedManifest.probes.length
        );
      });

      const finalReport = (await (
        await fetch(`${started.session.collector.url}/api/report`)
      ).json()) as CollectorReport;
      expect(finalReport.buildId).toBe('dev');
      expect(finalReport.builds).toMatchObject([
        {
          buildId: 'dev',
          probeCount: updatedManifest.probes.length,
        },
      ]);

      const ingestLogs = stdoutLines.filter((line) =>
        line.includes('Loaded manifest'),
      );
      expect(ingestLogs.length).toBeGreaterThanOrEqual(1);
      expect(ingestLogs.length).toBeLessThanOrEqual(2);
    });

    test('should warn accurately when dev binds to a non-loopback host without claiming COLDPATH_API_KEY applies', async () => {
      const rootDir = await createTempDirFixture();
      const stderrLines: string[] = [];

      const started = await startCli(
        [
          'dev',
          '--host',
          '0.0.0.0',
          '--port',
          '0',
          '--db',
          ':memory:',
          '--root',
          rootDir,
        ],
        {
          env: {},
          stdout: () => {},
          stderr: (line) => stderrLines.push(line),
        },
      );

      expect(started.ok).toBe(true);
      if (!started.ok || started.kind !== 'running') {
        throw new Error('Expected running CLI session');
      }
      activeSessions.push(started.session);

      const warning = stderrLines.find((line) => line.includes('0.0.0.0'));
      expect(warning).toBeDefined();
      expect(warning).toContain('coldpath serve');
      expect(warning).not.toContain('Set COLDPATH_API_KEY to protect');
    });
  });
});

describe('coldpath CLI binary (dist/cli.js)', () => {
  test('should include Node ESM shebang and print usage on --help', async () => {
    const source = await readFile(CLI_BINARY_PATH, 'utf8');
    expect(source.startsWith('#!/usr/bin/env node\n')).toBe(true);

    const { stdout, stderr } = await execFileAsync(process.execPath, [
      CLI_BINARY_PATH,
      '--help',
    ]);
    expect(stderr).toBe('');
    expect(stdout).toContain('coldpath dev');
    expect(stdout).toContain('coldpath serve');
  });

  test('should shut down cleanly on SIGTERM without hanging', async () => {
    const rootDir = await createTempDirFixture();
    const child = spawn(
      process.execPath,
      [
        CLI_BINARY_PATH,
        'dev',
        '--root',
        rootDir,
        '--port',
        '0',
        '--db',
        ':memory:',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let output = '';
    let sigtermSent = false;
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        reject(
          new Error(`CLI process did not exit on SIGTERM. Output:\n${output}`),
        );
      }, 3000);

      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8');
        if (!sigtermSent && output.includes('listening at http://')) {
          sigtermSent = true;
          child.kill('SIGTERM');
        }
      });

      child.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });

      child.on('close', (code) => {
        clearTimeout(timeout);
        resolve(code);
      });
    });

    expect(exitCode).toBe(0);
  });
});
