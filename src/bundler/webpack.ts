import type { UnpluginInstance } from 'unplugin';

import type { UntrodPluginOptions } from './build-session.ts';
import { untrodUnplugin } from './plugin.ts';

export type { UntrodPluginOptions, FilterPattern } from './build-session.ts';

/** Webpack plugin for `untrod` branch instrumentation and Manifest emission. */
export const untrod: UnpluginInstance<
  UntrodPluginOptions | undefined,
  false
>['webpack'] = untrodUnplugin.webpack;
