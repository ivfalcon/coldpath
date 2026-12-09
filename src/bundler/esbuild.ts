import { untrodUnplugin } from './plugin.ts';

export type { UntrodPluginOptions, FilterPattern } from './build-session.ts';

/** esbuild plugin for `untrod` branch instrumentation and Manifest emission. */
export const untrod = untrodUnplugin.esbuild;
