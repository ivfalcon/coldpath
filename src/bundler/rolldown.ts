import { untrodUnplugin } from './plugin.ts';

export type { UntrodPluginOptions, FilterPattern } from './build-session.ts';

/** Rolldown plugin for `untrod` branch instrumentation and Manifest emission. */
export const untrod = untrodUnplugin.rolldown;
