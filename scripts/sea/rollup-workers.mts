import { babel } from '@rollup/plugin-babel'

import type { Plugin } from 'rollup'

export function seaWorkerTypeScript(): Plugin {
  return babel({
    babelHelpers: 'bundled',
    babelrc: false,
    configFile: false,
    extensions: ['.mts'],
    presets: ['@babel/preset-typescript'],
  })
}
