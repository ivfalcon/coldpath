import { ramalUnplugin } from './plugin.ts';

export type { RamalPluginOptions, FilterPattern } from './build-session.ts';

/** Rolldown plugin for `ramal` branch instrumentation and Manifest emission. */
export const ramal = ramalUnplugin.rolldown;
