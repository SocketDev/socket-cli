import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { Linter } from 'eslint'

import socket from '../../../../.config/oxlint-plugin/index.mjs'
import { isMainModule } from '../../../lib/is-main-module.mts'
import { runMain } from '../../../lib/run-main.mts'

export function checkSeaCodegen(stage) {
  const errors = []
  const files = ['dist', 'tools/cdxgen', 'tools/synp'].flatMap(directory =>
    readdirSync(path.join(stage, directory), { recursive: true })
      .filter(file => /\.[cm]?js$/u.test(file))
      .map(file => directory + '/' + file.split(path.sep).join('/'))
      .sort(),
  )
  if (!files.includes('dist/cli.js')) {
    throw new Error('Missing SEA entry point dist/cli.js')
  }

  for (const file of ['bootstrap.cjs', ...files]) {
    const code = readFileSync(path.join(stage, file), 'utf8')
    const linter = new Linter()
    const messages = linter.verify(
      code,
      {
        languageOptions: {
          sourceType:
            file.endsWith('.mjs') ||
            (file.startsWith('tools/cdxgen/') && file.endsWith('.js'))
              ? 'module'
              : 'commonjs',
        },
        plugins: { socket },
        rules: { 'socket/no-dynamic-codegen': 'error' },
      },
      { allowInlineConfig: false },
    )
    for (const { column, line, message } of messages) {
      errors.push(file + ':' + line + ':' + column + ' ' + message)
    }
  }
  if (errors.length) {
    throw new Error(
      'SEA code check failed. Replace dynamic code with static code.\n' +
        errors.join('\n'),
    )
  }
}

if (isMainModule(import.meta.url)) {
  const help = 'Usage: pnpm run check:codegen <stage-directory>'
  runMain(
    () => {
      const [stage, ...extra] = process.argv.slice(2)
      if (!stage || extra.length) {
        throw new Error(help)
      }
      checkSeaCodegen(stage)
    },
    {
      describe:
        'Check staged native CLI files for code generated from strings.',
      help,
    },
  )
}
