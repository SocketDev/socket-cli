import { execFileSync } from 'node:child_process'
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

import { getNodeAssets } from '@opentui/core/node-assets'
import fastGlob from 'fast-glob'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import createDistConfig from '../../../.config/rolldown.dist.config.mjs'
import { spawnAsync } from '../../../scripts/lib/spawn.js'
import {
  checkBundle,
  validators,
} from '../../../scripts/rolldown/validators.mjs'
import { detectLinuxLibc } from '../../../src/sea/paths/native-tools.mts'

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

vi.mock('../../../scripts/lib/spawn.js', async original => ({
  ...(await original<typeof import('../../../scripts/lib/spawn.js')>()),
  spawnAsync: vi.fn(),
}))

vi.mock('../../../src/sea/paths/native-tools.mts', async original => {
  const actual =
    await original<typeof import('../../../src/sea/paths/native-tools.mts')>()
  return { ...actual, detectLinuxLibc: vi.fn(actual.detectLinuxLibc) }
})

vi.mock('@opentui/core/node-assets', async original => {
  const actual = await original<typeof import('@opentui/core/node-assets')>()
  return { ...actual, getNodeAssets: vi.fn(actual.getNodeAssets) }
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
        homepage: 'https://example.org',
        devDependencies: { '@cyclonedx/cdxgen': '1.0.0', synp: '1.0.0' },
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

it('refreshes the lockfile from the distribution workspace when present', async () => {
  await write('pnpm-lock.yaml', "lockfileVersion: '9.0'\npackages: {}\n")
  vi.mocked(spawnAsync).mockResolvedValueOnce({ code: 0, signal: null })

  await writeCoreBundle()

  expect(spawnAsync).toHaveBeenCalledWith(
    'pnpm',
    [
      'install',
      '--frozen-lockfile=false',
      '--config.confirmModulesPurge=false',
    ],
    { cwd: workspace.root, stdio: 'inherit' },
  )
})

it('rewrites external Blessed requires in the CLI and component bundles', async () => {
  const configurations = await createDistConfig()
  const core = configurations.find(config => typeof config.input === 'object')
  const table = configurations.find(
    config =>
      typeof config.input === 'object' && 'lib/widget/table' in config.input,
  )
  const source = 'require("blessed/lib/widget")'
  const rewrite = (config: typeof core, fileName: string) => {
    if (!Array.isArray(config?.plugins)) {
      throw new Error('Expected Rolldown plugins')
    }
    let code = source
    for (const plugin of config.plugins) {
      if (
        plugin?.name === 'socket-modify' &&
        typeof plugin.renderChunk === 'function'
      ) {
        code = plugin.renderChunk(code, { fileName })?.code ?? code
      }
    }
    return code
  }
  expect(rewrite(core, 'cli.js')).toBe(
    'require("../external/blessed/lib/widget")',
  )
  expect(rewrite(table, 'lib/widget/table.js')).toBe(
    'require("../../../blessed/lib/widget")',
  )
})

it('rejects a component source reported outside the distribution source tree', async () => {
  const glob = vi
    .spyOn(fastGlob, 'glob')
    .mockResolvedValueOnce([fromRoot('outside.mjs')])
  try {
    await expect(createDistConfig()).rejects.toThrow(
      'Unexpected Blessed source path outside src/external',
    )
  } finally {
    glob.mockRestore()
  }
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

it('stages the musl OpenTUI library for a Linux musl target', async () => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  const configurations = await createDistConfig()
  const native = configurations.find(
    config =>
      typeof config.input === 'string' &&
      config.input.endsWith(path.join('sea', 'opentui.mts')),
  )
  const stage = Array.isArray(native?.plugins)
    ? native.plugins.find(
        plugin => plugin.name === 'socket-sea-opentui-library',
      )?.writeBundle
    : undefined
  if (typeof stage !== 'function') {
    throw new Error('Missing OpenTUI write hook')
  }

  const packageName = '@opentui/core-linux-x64-musl'
  const packageDir = `node_modules/${packageName}`
  const assetName = 'libopentui.so'
  const source = fromRoot(`${packageDir}/${assetName}`)
  // Only the ELF magic and little-endian x64 machine ID are needed to stage it.
  const bytes = Buffer.alloc(20)
  bytes.writeUInt32BE(0x7f454c46)
  bytes.writeUInt16LE(62, 18)
  await Promise.all([
    write('pnpm-lock.yaml', "lockfileVersion: '9.0'\npackages: {}\n"),
    write(
      `${packageDir}/package.json`,
      JSON.stringify({ name: packageName, version: '1.0.0' }),
    ),
    mkdir(fromRoot('dist/opentui'), { recursive: true }),
  ])
  await writeFile(source, bytes)

  vi.stubGlobal(
    'process',
    Object.create(process, {
      arch: { value: 'x64' },
      platform: { value: 'linux' },
    }),
  )
  vi.mocked(detectLinuxLibc).mockReturnValueOnce('musl')
  vi.mocked(getNodeAssets).mockReturnValueOnce([
    { key: `${packageName}/${assetName}`, source },
  ])
  try {
    await stage()
    expect(getNodeAssets).toHaveBeenLastCalledWith({
      arch: 'x64',
      libc: 'musl',
      platform: 'linux',
    })
    expect(await readFile(fromRoot(`dist/opentui/${assetName}`))).toEqual(bytes)
  } finally {
    vi.unstubAllGlobals()
  }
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

it.each([
  'null',
  'H[1](R, function () { return {valid: false, errors: []} })',
  'H[3](R, EF[1])',
  'H[1](R, EF[3])',
  'H[1](R, H[1])',
])('stops the build if Ata emits %s instead of a full check', entry => {
  const code = `const H = [function(){}, function(){}, function(){}];
    const EF = [function(){}, function(){}, function(){}];
    const validators = [H[0](R, EF[0]), ${entry}, H[2](R, EF[2])];
    export default validators;`
  expect(() => checkBundle(code)).toThrow('Ata failed to compile')
})

it('ships one self-contained validator bundle without runtime code generation', async () => {
  const id = require.resolve('../../../src/validation/compiled.mts')
  const code = validators.load(id)
  expect(validators.load(id + '.map')).toBeNull()
  await writeFile(path.join(workspace.root, 'validators.mjs'), code)
  execFileSync(
    process.execPath,
    ['--disallow-code-generation-from-strings', '--input-type=module'],
    {
      cwd: workspace.root,
      input: `import assert from 'node:assert/strict'
        import checks from './validators.mjs'
        const [v1, v2, facts] = checks
        assert(v1({ ignore: ['vendor'], enabled: false }).valid)
        assert(!v1({ unknown: true }).valid)
        assert(v2({ version: 2, issueRules: { ok: false } }).valid)
        const invalid = v2({ version: 'bad', githubApp: { enabled: 'bad' } })
        assert.deepEqual(invalid.errors.map(e => e.instancePath), ['/version', '/githubApp/enabled'])
        const input = { components: [{ extra: 1 }] }
        assert(facts(input).valid)
        assert.deepEqual(input.components, [{ extra: 1 }])
        const bad = facts({ components: [null] })
        assert(!bad.valid)
        assert.equal(bad.errors[0].instancePath, '/components/0')`,
    },
  )
})
