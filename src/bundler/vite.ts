import { untrodUnplugin } from './plugin.ts';

export type { UntrodPluginOptions, FilterPattern } from './build-session.ts';

/** Vite plugin for `untrod` branch instrumentation and Manifest emission. */
export const untrod = untrodUnplugin.vite;
