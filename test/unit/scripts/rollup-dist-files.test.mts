import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import createDistConfig from '../../../.config/rollup.dist.config.mjs'

const workspace = vi.hoisted(() => ({ root: '' }))
vi.mock('../../../scripts/constants.js', async original => {
  const constants =
    await original<typeof import('../../../scripts/constants.js')>()
  const paths: Record<string, readonly string[]> = {
    rootPath: [],
    distPath: ['dist'],
    externalPath: ['external'],
    blessedPath: ['external', 'blessed'],
    blessedContribPath: ['external', 'blessed-contrib'],
    rootPackageLockPath: ['pnpm-lock.yaml'],
  }
  return {
    ...constants,
    default: new Proxy(
      {},
      {
        get(_target, key) {
          return typeof key === 'string' && Object.hasOwn(paths, key)
            ? path.join(workspace.root, ...paths[key]!)
            : Reflect.get(constants.default, key)
        },
      },
    ),
  }
})

vi.mock('trash', () => ({
  default: async (files: string[]) => {
    for (const file of files) {
      const relative = path.relative(workspace.root, file)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error('Unexpected path outside the build fixture')
      }
    }
    await Promise.all(
      files.map(file => rm(file, { recursive: true, force: true })),
    )
  },
}))

const require = createRequire(import.meta.url)
const bin = {
  socket: 'dist/cli.js',
  'socket-npm': 'dist/npm-cli.js',
  'socket-npx': 'dist/npx-cli.js',
  'socket-pnpm': 'dist/pnpm-cli.js',
  'socket-yarn': 'dist/yarn-cli.js',
}
const fromRoot = (file: string) => path.join(workspace.root, file)

async function write(file: string, content: string) {
  const destination = fromRoot(file)
  await mkdir(path.dirname(destination), { recursive: true })
  await writeFile(destination, content)
}

beforeEach(async () => {
  workspace.root = await mkdtemp(path.join(tmpdir(), 'socket-dist-output-'))
  const entry = require.resolve('@socketregistry/packageurl-js/package.json')
  const target = fromRoot('node_modules/@socketregistry/packageurl-js')
  await mkdir(path.dirname(target), { recursive: true })
  await symlink(path.dirname(entry), target, 'junction')
  await Promise.all([
    write(
      'package.json',
      JSON.stringify({
        name: 'socket',
        version: '1.0.0',
        bin,
        dependencies: { '@sentry/node': '1.0.0', retained: '2.0.0' },
      }),
    ),
    write(
      'node_modules/@sentry/node/package.json',
      JSON.stringify({ name: '@sentry/node', version: '3.0.0' }),
    ),
    write(
      'node_modules/blessed/lib/widget/index.js',
      '#!/usr/bin/env node\nrequire("blessed/vendor/helper")\n',
    ),
    write('node_modules/blessed/vendor/helper.js', 'module.exports = 1\n'),
    write('node_modules/blessed/usr/xterm', 'terminfo'),
    write('node_modules/blessed/usr/fonts/remove.txt', 'omit'),
    write('node_modules/blessed/LICENSE', 'license'),
    write('node_modules/blessed-contrib/LICENSE.md', 'contrib license'),
    write(
      'external/blessed-contrib/lib/table.js',
      'module.exports = require("blessed/lib/widget")',
    ),
    write('dist/vendor.js.map', 'unpublished source map'),
    write('dist/cli.js', 'preserve me'),
  ])
  vi.stubEnv('SOCKET_SEA_BUILD', '')
  vi.stubEnv('INLINED_SOCKET_CLI_LEGACY_BUILD', '')
  vi.stubEnv('INLINED_SOCKET_CLI_SENTRY_BUILD', '')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(workspace.root, { recursive: true, force: true })
})

async function writeCoreBundle() {
  const configurations = await createDistConfig()
  const core = configurations.find(config => typeof config.input === 'object')
  const finalize = core?.plugins?.find(
    plugin => typeof plugin?.writeBundle === 'function',
  )?.writeBundle
  if (typeof finalize !== 'function') {
    throw new Error('Missing distribution write hook')
  }
  await finalize()
  return JSON.parse(await readFile(fromRoot('package.json'), 'utf8'))
}

it('copies npm distribution files and keeps only the documented Blessed assets', async () => {
  const manifest = await writeCoreBundle()
  expect(manifest).toMatchObject({
    name: 'socket',
    bin,
    dependencies: { retained: '2.0.0' },
  })
  expect(manifest.dependencies).not.toHaveProperty('@sentry/node')
  await expect(readFile(fromRoot('dist/cli.js'), 'utf8')).resolves.toBe(
    'preserve me',
  )
  await expect(readFile(fromRoot('dist/vendor.js.map'))).rejects.toHaveProperty(
    'code',
    'ENOENT',
  )
  await expect(
    readFile(fromRoot('dist/init.gradle'), 'utf8'),
  ).resolves.toContain('gradle')
  await expect(
    readFile(fromRoot('dist/socket-completion.bash'), 'utf8'),
  ).resolves.toContain('socket_completion')
  await expect(
    readFile(fromRoot('external/blessed/usr/xterm'), 'utf8'),
  ).resolves.toBe('terminfo')
  await expect(
    readFile(fromRoot('external/blessed/usr/fonts/remove.txt')),
  ).rejects.toHaveProperty('code', 'ENOENT')
  await expect(
    readFile(fromRoot('external/blessed/LICENSE'), 'utf8'),
  ).resolves.toBe('license')
  await expect(
    readFile(fromRoot('external/blessed-contrib/LICENSE.md'), 'utf8'),
  ).resolves.toBe('contrib license')
  await expect(
    readFile(fromRoot('external/blessed/lib/widget/index.js'), 'utf8'),
  ).resolves.toMatch(
    /^#!\/usr\/bin\/env node\r?\n'use strict'\r?\n\r?\nrequire\("\.\.\/\.\.\/vendor\/helper"\)/u,
  )
  await expect(
    readFile(fromRoot('external/blessed-contrib/lib/table.js'), 'utf8'),
  ).resolves.toContain('require("../../blessed/lib/widget")')
})

it('keeps the legacy CLI alias when writing a legacy distribution', async () => {
  vi.stubEnv('INLINED_SOCKET_CLI_LEGACY_BUILD', 'true')
  expect(await writeCoreBundle()).toMatchObject({
    name: '@socketsecurity/cli',
    bin: { cli: 'dist/cli.js', ...bin },
  })
})

it('uses Sentry-specific executable names and the installed Sentry version', async () => {
  vi.stubEnv('INLINED_SOCKET_CLI_SENTRY_BUILD', 'true')
  const manifest = await writeCoreBundle()
  expect(manifest).toMatchObject({
    name: '@socketsecurity/cli-with-sentry',
    bin: {
      'socket-with-sentry': 'dist/cli.js',
      'socket-npm-with-sentry': 'dist/npm-cli.js',
    },
    dependencies: { '@sentry/node': '3.0.0', retained: '2.0.0' },
  })
  expect(manifest.bin).not.toHaveProperty('socket')
})

it('stages the native OpenTUI library, digest and provenance together', async () => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  await write('pnpm-lock.yaml', "lockfileVersion: '9.0'\npackages: {}\n")
  const configurations = await createDistConfig()
  const native = configurations.find(
    config =>
      typeof config.input === 'string' &&
      config.input.endsWith(path.join('sea', 'opentui.mts')),
  )
  if (!native || !Array.isArray(native.plugins)) {
    throw new Error('Missing native OpenTUI configuration')
  }
  const stage = native.plugins.find(
    plugin => plugin.name === 'socket-sea-opentui-library',
  )?.writeBundle
  if (typeof stage !== 'function') {
    throw new Error('Missing OpenTUI write hook')
  }
  const { seaNativeToolPaths } = await import(
    '../../../src/sea/paths/native-tools.mts'
  )
  const { createHash } = await import('node:crypto')
  const { binary, digest } = seaNativeToolPaths('opentui', process.platform)
  await mkdir(path.dirname(fromRoot(binary)), { recursive: true })
  await stage()
  const content = await readFile(fromRoot(binary))
  const hash = createHash('sha256').update(content).digest('hex')
  expect(await readFile(fromRoot(digest), 'utf8')).toBe(hash + '\n')
  const inventory = JSON.parse(
    await readFile(
      fromRoot('dist/opentui/THIRD-PARTY-NOTICES-opentui-platform.json'),
      'utf8',
    ),
  )
  expect(inventory.packages).toEqual([
    expect.objectContaining({
      name: expect.stringMatching(/^@opentui\/core-/u),
      files: expect.arrayContaining([
        expect.objectContaining({
          path: path.basename(binary),
          outputSha256: hash,
          sourceSha256: hash,
        }),
      ]),
    }),
  ])
})
