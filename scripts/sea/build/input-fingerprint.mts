import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, promises as fs, statSync } from 'node:fs'
import path from 'node:path'

import fastGlob from 'fast-glob'

import { SIGNED_OPENTUI_PATH } from '../stage/opentui.mts'
import { digestFile } from '../../lib/digest-file.mts'

export const NPM_DIST_ENTRY_POINTS = {
  'npm-cli': 'npm-cli.mts',
  'npx-cli': 'npx-cli.mts',
  'pnpm-cli': 'pnpm-cli.mts',
  'yarn-cli': 'yarn-cli.mts',
  'shadow-npm-bin': 'shadow/npm/bin.mts',
  'shadow-npm-inject': 'shadow/npm/inject.mts',
  'shadow-npx-bin': 'shadow/npx/bin.mts',
  'shadow-pnpm-bin': 'shadow/pnpm/bin.mts',
  'shadow-yarn-bin': 'shadow/yarn/bin.mts',
} as const

const OVERRIDES = 'src/commands/optimize/packages/npm'
const BUILD_FILES = [
  'src/**/*',
  '.config/rollup*.mjs',
  '.config/oxlint-plugin/**/*.mjs',
  '.config/release-tools.json',
  '.config/babel.config.js',
  'scripts/constants.js',
  'scripts/lib/**/*',
  'scripts/utils/**/*',
  'scripts/rollup/**/*',
  'scripts/sea/**/*',
  'scripts/paths/uv.mts',
  'scripts/refresh/completion.mts',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'patches/**/*',
  'requirements.json',
  'translations.json',
  'LICENSE',
]

export async function fingerprintSeaBuildInputs(
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const files = await fastGlob(BUILD_FILES, {
    cwd: root,
    dot: true,
    ignore: [
      ...Object.values(NPM_DIST_ENTRY_POINTS).map(file => `src/${file}`),
      'src/external/blessed-contrib/**',
      'src/instrument-with-sentry.mts',
      'src/sea/README.md',
      '**/node_modules/**',
      '**/.git/**',
    ],
  })
  const fingerprint = createHash('sha256')
  // The dotenv file can affect bundling. Track its metadata without recording its contents.
  const dotenv = statSync(path.join(root, '.env.local'), {
    throwIfNoEntry: false,
  })
  fingerprint.update(
    JSON.stringify([env['VITEST'] ?? '', dotenv?.mtimeMs, dotenv?.ctimeMs]),
  )
  const signedLibrary = env[SIGNED_OPENTUI_PATH]
  if (signedLibrary) {
    const digest = await digestFile(signedLibrary)
    fingerprint.update(JSON.stringify([SIGNED_OPENTUI_PATH, digest]))
  }
  const overrideRoot = path.join(root, OVERRIDES)
  if (existsSync(overrideRoot)) {
    // The archive uses the index's file set and executable bits, and working-tree contents.
    const index = execFileSync(
      'git',
      ['ls-files', '--stage', '-z', '--', '.'],
      {
        cwd: overrideRoot,
        encoding: 'utf8',
      },
    )
    for (const entry of index.split('\0')) {
      if (entry) {
        const tab = entry.indexOf('\t')
        const [mode, , stage] = entry.slice(0, tab).split(' ')
        fingerprint.update(JSON.stringify([mode, stage, entry.slice(tab + 1)]))
      }
    }
  }
  files.sort()
  for (let offset = 0; offset < files.length; offset += 32) {
    // eslint-disable-next-line no-await-in-loop -- Bound open file descriptors.
    const digests = await Promise.all(
      files.slice(offset, offset + 32).map(async file => {
        const contents = await fs.readFile(path.join(root, file))
        return [file, createHash('sha256').update(contents).digest('hex')]
      }),
    )
    for (const digest of digests) {
      fingerprint.update(JSON.stringify(digest))
    }
  }
  return fingerprint.digest('hex')
}
