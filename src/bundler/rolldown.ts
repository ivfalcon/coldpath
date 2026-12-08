import { coldpathUnplugin } from './plugin.ts';

export type { ColdpathPluginOptions, FilterPattern } from './build-session.ts';

/** Rolldown plugin for `coldpath` branch instrumentation and Manifest emission. */
export const coldpath = coldpathUnplugin.rolldown;
