import { ramalUnplugin } from './plugin.ts';

export type { RamalPluginOptions, FilterPattern } from './build-session.ts';

/** Rollup plugin for `ramal` branch instrumentation and Manifest emission. */
export const ramal = ramalUnplugin.rollup;
