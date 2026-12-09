import type { UnpluginInstance } from 'unplugin';

import type { RamalPluginOptions } from './build-session.ts';
import { ramalUnplugin } from './plugin.ts';

export type { RamalPluginOptions, FilterPattern } from './build-session.ts';

/** Webpack plugin for `ramal` branch instrumentation and Manifest emission. */
export const ramal: UnpluginInstance<
  RamalPluginOptions | undefined,
  false
>['webpack'] = ramalUnplugin.webpack;
