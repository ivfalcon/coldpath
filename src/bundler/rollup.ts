import { untrodUnplugin } from './plugin.ts';

export type { UntrodPluginOptions, FilterPattern } from './build-session.ts';

/** Rollup plugin for `untrod` branch instrumentation and Manifest emission. */
export const untrod = untrodUnplugin.rollup;
