import type { UnpluginInstance } from 'unplugin';

import type { ColdpathPluginOptions } from './build-session.ts';
import { coldpathUnplugin } from './plugin.ts';

export type { ColdpathPluginOptions, FilterPattern } from './build-session.ts';

/** Rspack plugin for `coldpath` branch instrumentation and Manifest emission. */
export const coldpath: UnpluginInstance<
  ColdpathPluginOptions | undefined,
  false
>['rspack'] = coldpathUnplugin.rspack;
