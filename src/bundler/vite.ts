import { coldpathUnplugin } from './plugin.ts';

export type { ColdpathPluginOptions, FilterPattern } from './build-session.ts';

/** Vite plugin for `coldpath` branch instrumentation and Manifest emission. */
export const coldpath = coldpathUnplugin.vite;
