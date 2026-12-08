import type { UnpluginInstance } from 'unplugin';

import type { ColdpathPluginOptions } from './build-session.ts';
import { coldpathUnplugin } from './plugin.ts';

export type { ColdpathPluginOptions, FilterPattern } from './build-session.ts';

/** Webpack plugin for `coldpath` branch instrumentation and Manifest emission. */
export const coldpath: UnpluginInstance<
  ColdpathPluginOptions | undefined,
  false
>['webpack'] = coldpathUnplugin.webpack;
