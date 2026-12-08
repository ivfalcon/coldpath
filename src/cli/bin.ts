#!/usr/bin/env node

import { startCli, type CliSession } from './cli.ts';

async function main(): Promise<void> {
  const state: {
    activeSession: CliSession | null;
    shutdownRequested: boolean;
  } = {
    activeSession: null,
    shutdownRequested: false,
  };

  const closeSession = (session: CliSession): void => {
    session.close().catch((error: unknown) => {
      const message =
        error instanceof Error ? error.message : 'Failed to close Collector';
      console.error(`[coldpath] ${message}`);
      process.exitCode = 1;
    });
  };

  const handleShutdown = (): void => {
    if (state.shutdownRequested) {
      return;
    }
    state.shutdownRequested = true;
    process.off('SIGINT', handleShutdown);
    process.off('SIGTERM', handleShutdown);
    if (state.activeSession !== null) {
      closeSession(state.activeSession);
    }
  };

  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);

  const result = await startCli(process.argv.slice(2));

  if (!result.ok) {
    process.off('SIGINT', handleShutdown);
    process.off('SIGTERM', handleShutdown);
    console.error(`[coldpath] ${result.message}`);
    process.exitCode = 1;
    return;
  }

  if (result.kind === 'help') {
    process.off('SIGINT', handleShutdown);
    process.off('SIGTERM', handleShutdown);
    console.log(result.text);
    return;
  }

  state.activeSession = result.session;
  if (state.shutdownRequested) {
    closeSession(state.activeSession);
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error ? error.message : 'Unexpected CLI error';
  console.error(`[coldpath] ${message}`);
  process.exitCode = 1;
});
