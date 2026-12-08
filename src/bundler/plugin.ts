import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { createUnplugin, type UnpluginInstance } from 'unplugin';

import { type SourceMap } from '../core/instrument.ts';
import { type Manifest } from '../core/manifest.ts';
import {
  createBuildSession,
  injectBuildMetadata,
  type BuildSession,
  type ColdpathPluginOptions,
} from './build-session.ts';

const PLUGIN_NAME = 'coldpath';
const DEV_MANIFEST_ENDPOINT = '/__coldpath/manifest.json';
const JS_ASSET_PATTERN = /\.[cm]?js$/i;

interface MutableSourceMap {
  version: number;
  sources: string[];
  names: string[];
  mappings: string;
}

interface CompilerAssetLike {
  source(): string | Buffer;
}

interface CompilationLike {
  hooks: {
    processAssets: {
      tap(
        options: { name: string; stage: number },
        fn: (assets: Record<string, CompilerAssetLike>) => void,
      ): void;
    };
  };
  updateAsset(name: string, source: unknown): void;
}

interface CompilerLike {
  context?: string;
  webpack: {
    Compilation: {
      PROCESS_ASSETS_STAGE_OPTIMIZE_INLINE: number;
    };
    sources: {
      RawSource: new (value: string) => unknown;
    };
  };
  hooks: {
    thisCompilation: {
      tap(name: string, fn: (compilation: CompilationLike) => void): void;
    };
  };
}

function isCompilerLike(value: unknown): value is CompilerLike {
  return (
    value !== null &&
    typeof value === 'object' &&
    'hooks' in value &&
    'webpack' in value
  );
}

function toMutableSourceMap(map: SourceMap): MutableSourceMap {
  return {
    version: map.version,
    sources: [...map.sources],
    names: [...map.names],
    mappings: map.mappings,
  };
}

async function writeManifestFile(
  manifestPath: string,
  manifest: Manifest,
): Promise<void> {
  await mkdir(path.dirname(manifestPath), { recursive: true });
  await writeFile(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );
}

function wireWebpackLikeCompiler(
  rawCompiler: unknown,
  session: BuildSession,
): void {
  if (!isCompilerLike(rawCompiler)) {
    return;
  }

  if (
    typeof rawCompiler.context === 'string' &&
    rawCompiler.context.trim().length > 0
  ) {
    session.setDefaultRoot(rawCompiler.context);
  }

  const stage =
    rawCompiler.webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_INLINE;
  const { RawSource } = rawCompiler.webpack.sources;

  rawCompiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
    compilation.hooks.processAssets.tap(
      { name: PLUGIN_NAME, stage },
      (assets) => {
        const manifest = session.getManifest();
        const metadata = {
          buildId: manifest.buildId,
          probeCount: manifest.probes.length,
        };

        for (const [assetName, asset] of Object.entries(assets)) {
          if (!JS_ASSET_PATTERN.test(assetName)) {
            continue;
          }
          const rawSource = asset.source();
          const code =
            typeof rawSource === 'string'
              ? rawSource
              : rawSource.toString('utf8');
          const injected = injectBuildMetadata(code, metadata);
          if (injected !== null) {
            compilation.updateAsset(assetName, new RawSource(injected.code));
          }
        }
      },
    );
  });
}

/**
 * Shared `unplugin` instance backing all `coldpath/<bundler>` subpath adapters.
 * Instruments project branches during `transform`, injects build metadata into
 * emitted chunks/assets, and writes `.coldpath/manifest.json` outside build output.
 */
export const coldpathUnplugin: UnpluginInstance<
  ColdpathPluginOptions | undefined,
  false
> = createUnplugin((options?: ColdpathPluginOptions) => {
  const session = createBuildSession(options);
  let isViteServe = false;
  let devWriteQueue: Promise<void> = Promise.resolve();

  function renderChunkMetadata(
    code: string,
  ): { code: string; map: MutableSourceMap } | null {
    const manifest = session.getManifest();
    const injected = injectBuildMetadata(code, {
      buildId: manifest.buildId,
      probeCount: manifest.probes.length,
    });
    if (injected === null) {
      return null;
    }
    return {
      code: injected.code,
      map: toMutableSourceMap(injected.map),
    };
  }

  return {
    name: PLUGIN_NAME,
    enforce: 'pre',

    buildStart(): void {
      session.reset();
    },

    async transform(code: string, id: string) {
      if (!session.shouldInstrument(id)) {
        return null;
      }

      const result = session.transformFile(code, id);
      if (result.action === 'skip') {
        return null;
      }
      if (result.action === 'warn') {
        this.warn(result.message);
        return null;
      }

      if (isViteServe) {
        const manifest = session.getManifest();
        const manifestPath = session.getManifestPath();
        const nextWrite = devWriteQueue
          .catch(() => undefined)
          .then(() => writeManifestFile(manifestPath, manifest));
        devWriteQueue = nextWrite;
        await nextWrite;
      }

      return {
        code: result.code,
        map: toMutableSourceMap(result.map),
      };
    },

    async buildEnd(): Promise<void> {
      if (isViteServe) {
        return;
      }
      await writeManifestFile(session.getManifestPath(), session.getManifest());
    },

    vite: {
      config(_userConfig, env) {
        if (env.command !== 'serve') {
          return undefined;
        }
        session.setDefaultBuildId('dev');
        return {
          define: {
            __COLDPATH_BUILD_ID__: JSON.stringify(
              session.getManifest().buildId,
            ),
          },
        };
      },

      configResolved(config) {
        session.setDefaultRoot(config.root);
        isViteServe = config.command === 'serve';
      },

      configureServer(server) {
        server.middlewares.use(DEV_MANIFEST_ENDPOINT, (_req, res) => {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(`${JSON.stringify(session.getManifest(), null, 2)}\n`);
        });
      },

      renderChunk(code) {
        return renderChunkMetadata(code);
      },
    },

    rollup: {
      renderChunk(code) {
        return renderChunkMetadata(code);
      },
    },

    rolldown: {
      renderChunk(code) {
        return renderChunkMetadata(code);
      },
    },

    esbuild: {
      config(esbuildOptions) {
        if (
          typeof esbuildOptions.absWorkingDir === 'string' &&
          esbuildOptions.absWorkingDir.trim().length > 0
        ) {
          session.setDefaultRoot(esbuildOptions.absWorkingDir);
        }
        session.setDefaultBuildId(randomBytes(8).toString('hex'));
        esbuildOptions.define = {
          ...esbuildOptions.define,
          __COLDPATH_BUILD_ID__: JSON.stringify(session.getManifest().buildId),
        };
      },
    },

    webpack(compiler) {
      wireWebpackLikeCompiler(compiler, session);
    },

    rspack(compiler) {
      wireWebpackLikeCompiler(compiler, session);
    },
  };
});
