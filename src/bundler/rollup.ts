import { coldpathUnplugin } from './plugin.ts';

export type { ColdpathPluginOptions, FilterPattern } from './build-session.ts';

/** Rollup plugin for `coldpath` branch instrumentation and Manifest emission. */
export const coldpath = coldpathUnplugin.rollup;
