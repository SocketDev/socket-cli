import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { rollup } from 'rollup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import baseConfig from '../../../.config/rollup.base.config.mjs'
import createDistConfig, {
  copyPackageUrl,
} from '../../../.config/rollup.dist.config.mjs'
import { normalizePath } from '../../../scripts/lib/path.js'
import constants from '../../../src/constants.mts'

describe('PackageURL build output', () => {
  let root: string
  let source: string
  let dist: string
  let destination: string

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'rollup-dist-'))
    source = path.join(root, 'source')
    dist = path.join(root, 'dist')
    destination = path.join(dist, 'packageurl-js')
    await mkdir(source)
    await writeFile(path.join(source, 'index.js'), 'source')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('replaces only the generated package', async () => {
    await mkdir(destination, { recursive: true })
    await writeFile(path.join(destination, 'stale.js'), 'old')
    await writeFile(path.join(dist, 'cli.js'), 'cli')
    await copyPackageUrl(root, source, destination)
    expect(existsSync(path.join(destination, 'stale.js'))).toBe(false)
    expect(await readFile(path.join(destination, 'index.js'), 'utf8')).toBe(
      'source',
    )
    expect(await readFile(path.join(dist, 'cli.js'), 'utf8')).toBe('cli')
  })

  it('includes PackageURL license and source provenance in the native distribution', async () => {
    const notices = path.join(root, 'notices')
    await Promise.all([
      writeFile(
        path.join(source, 'package.json'),
        '{"name":"fixture-packageurl","version":"1.0.0","license":"MIT"}',
      ),
      writeFile(path.join(source, 'LICENSE'), 'Fixture MIT text'),
      writeFile(
        path.join(root, 'pnpm-lock.yaml'),
        "lockfileVersion: '9.0'\npackages:\n  fixture-packageurl@1.0.0: {}\n",
      ),
    ])

    await copyPackageUrl(root, source, destination, notices)

    const inventory = JSON.parse(
      await readFile(
        path.join(notices, 'THIRD-PARTY-NOTICES-packageurl.json'),
        'utf8',
      ),
    )
    expect(inventory).toMatchObject({
      bundle: 'packageurl',
      packages: [
        {
          name: 'fixture-packageurl',
          files: expect.arrayContaining([
            expect.objectContaining({
              path: 'index.js',
              sourceSha256: expect.any(String),
            }),
          ]),
          legalDocuments: [expect.objectContaining({ packagePath: 'LICENSE' })],
        },
      ],
    })
  })

  it('refuses to replace files through a linked dist folder', async () => {
    await symlink(source, dist, 'junction')
    await expect(copyPackageUrl(root, source, destination)).rejects.toThrow(
      'linked folder',
    )
    expect(existsSync(destination)).toBe(false)
  })
})

describe('npm distribution bundle configuration', () => {
  it('ships the same retired token fingerprint in the SDK and CLI', async () => {
    const [vendor, runtime] = await Promise.all([
      readFile(new URL('../../../dist/vendor.js', import.meta.url), 'utf8'),
      readFile(
        new URL('../../../dist/runtime-constants.js', import.meta.url),
        'utf8',
      ),
    ])
    for (const code of [vendor, runtime]) {
      expect(code.includes(constants.SOCKET_RETIRED_API_TOKEN_SHA256)).toBe(
        true,
      )
      expect(/sktsec_t_[\w-]+_api/u.test(code)).toBe(false)
    }
  })

  it('publishes the CLI and package manager shims from distinct entry points', async () => {
    const configs = await createDistConfig()
    const core = configs.find(config => typeof config.input === 'object')
    if (
      !core ||
      !Array.isArray(core.output) ||
      typeof core.input !== 'object'
    ) {
      throw new Error('Missing the main Rollup bundle')
    }
    expect(core.input).toMatchObject({
      cli: expect.stringMatching(/src\/cli\.mts$/u),
      constants: expect.stringMatching(/src\/constants\.mts$/u),
      'npm-cli': expect.stringMatching(/src\/npm-cli\.mts$/u),
      'npx-cli': expect.stringMatching(/src\/npx-cli\.mts$/u),
      'pnpm-cli': expect.stringMatching(/src\/pnpm-cli\.mts$/u),
      'yarn-cli': expect.stringMatching(/src\/yarn-cli\.mts$/u),
    })
    const output = core.output[0]
    if (
      typeof output?.manualChunks !== 'function' ||
      typeof output.paths !== 'function'
    ) {
      throw new Error('Missing npm chunk routing')
    }
    const src = path.dirname(core.input.cli)
    const chunk = (file: string) =>
      output.manualChunks(normalizePath(path.join(src, file)), {
        getModuleIds: () => [][Symbol.iterator](),
        getModuleInfo: () => null,
      })
    expect(chunk('constants.mts')).toBe('constants')
    expect(chunk('constants/runtime.mts')).toBe('runtime-constants')
    expect(chunk('utils/spinner.mts')).toBe('spinner')
    expect(chunk('utils/spawn-sync.mts')).toBe('spawn-sync')
    expect(chunk('shadow/npm/bin.mts')).toBe('shadow-npm-bin')
    expect(chunk('shadow/npm/inject.mts')).toBe('shadow-npm-inject')
    expect(chunk('shadow/npx/bin.mts')).toBe('shadow-npx-bin')
    expect(chunk('shadow/pnpm/bin.mts')).toBe('shadow-pnpm-bin')
    expect(chunk('shadow/yarn/bin.mts')).toBe('shadow-yarn-bin')
    expect(chunk('utils/env.mts')).toBe('env-helpers')
    expect(chunk('utils/other-fixture.mts')).toBe('utils')
    expect(chunk('flags.mts')).toBe('flags')
    expect(chunk('../node_modules/fixture/index.js')).toBe('vendor')
    expect(chunk('commands/fixture.mts')).toBeNull()
    expect(output.paths('packageurl-js')).toMatch(/^\.\/packageurl-js\//u)
    expect(output.paths('@socketregistry/packageurl-js')).toBe(
      output.paths('packageurl-js'),
    )
    expect(output.paths('node:fs')).toBe('node:fs')
  })

  it('leaves builtin and Blessed imports external to the copied widget bundles', async () => {
    const configs = await createDistConfig()
    const widget = configs.find(
      config =>
        typeof config.input === 'string' && config.input.endsWith('bar.mjs'),
    )
    if (typeof widget?.external !== 'function') {
      throw new Error('Missing bundled chart configuration')
    }
    expect(widget.external('blessed/lib/widget', undefined, false)).toBe(true)
    expect(widget.external('node:fs', undefined, false)).toBe(true)
    expect(widget.external('another-package', undefined, false)).toBe(false)
  })
})

it('builds OpenTUI separately and omits npm shims from the native distribution', async () => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  vi.stubEnv('INLINED_SOCKET_CLI_PUBLISHED_BUILD', 'true')
  try {
    const configs = await createDistConfig()
    expect(configs).toHaveLength(2)
    const [ui, core] = configs
    expect(ui?.input).toEqual(
      expect.stringMatching(/src[\\/]sea[\\/]opentui\.mts$/u),
    )
    expect(ui?.output).toMatchObject({
      entryFileNames: 'prompt.mjs',
      format: 'es',
    })
    expect(core?.input).toEqual({
      cli: expect.stringMatching(/src[\\/]cli\.mts$/u),
      constants: expect.stringMatching(/src[\\/]constants\.mts$/u),
    })
    expect(core?.output).toEqual([
      expect.objectContaining({ sourcemap: false }),
    ])
  } finally {
    vi.unstubAllEnvs()
  }
})

describe('Rollup build metadata', () => {
  it.each([
    {
      variant: 'development',
      flags: {},
      packageName: 'socket',
      suffix: ':dev',
    },
    {
      variant: 'legacy',
      flags: { INLINED_SOCKET_CLI_LEGACY_BUILD: true },
      packageName: '@socketsecurity/cli',
      suffix: ':dev',
    },
    {
      variant: 'published Sentry',
      flags: {
        INLINED_SOCKET_CLI_PUBLISHED_BUILD: true,
        INLINED_SOCKET_CLI_SENTRY_BUILD: true,
      },
      packageName: '@socketsecurity/cli-with-sentry',
      suffix: '',
    },
  ])(
    'inlines consistent metadata for a $variant build',
    async ({ flags, packageName, suffix }) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'rollup-metadata-'))
      try {
        const input = path.join(root, 'entry.mts')
        await writeFile(
          input,
          `
        import { basename } from 'path'
        const buildInfo = {
          name: process.env.INLINED_SOCKET_CLI_NAME,
          version: process.env.INLINED_SOCKET_CLI_VERSION,
          hash: process.env.INLINED_SOCKET_CLI_VERSION_HASH,
          sameHash: process.env.INLINED_SOCKET_CLI_VERSION_HASH,
          published: process.env.INLINED_SOCKET_CLI_PUBLISHED_BUILD,
          legacy: process.env.INLINED_SOCKET_CLI_LEGACY_BUILD,
          sentry: process.env.INLINED_SOCKET_CLI_SENTRY_BUILD,
          cdxgen: process.env.INLINED_SOCKET_CLI_CYCLONEDX_CDXGEN_VERSION,
          synp: process.env.INLINED_SOCKET_CLI_SYNP_VERSION,
          homepage: process.env.INLINED_SOCKET_CLI_HOMEPAGE,
          sea: process.env.SOCKET_SEA_BUILD,
          vitest: process.env.VITEST,
          basename: basename('/tmp/fixture'),
        }
        export default buildInfo
      `,
        )
        const bundle = await rollup(
          baseConfig({
            input,
            buildEnv: {
              ...flags,
              INLINED_SOCKET_CLI_VERSION: '1.2.3',
              VITEST: true,
            },
          }),
        )
        try {
          const { output } = await bundle.generate({ format: 'cjs' })
          const chunk = output.find(item => item.type === 'chunk')
          expect(chunk?.imports).toEqual(['node:path'])
          const outputPath = path.join(root, 'bundle.cjs')
          if (!chunk) {
            throw new Error('Missing Rollup output chunk')
          }
          await writeFile(outputPath, chunk.code)
          const buildInfo = createRequire(import.meta.url)(outputPath)
          expect(buildInfo).toMatchObject({
            name: packageName,
            version: '1.2.3',
            basename: 'fixture',
          })
          expect(buildInfo.published).toBe(
            Boolean(flags.INLINED_SOCKET_CLI_PUBLISHED_BUILD),
          )
          expect(buildInfo.legacy).toBe(
            Boolean(flags.INLINED_SOCKET_CLI_LEGACY_BUILD),
          )
          expect(buildInfo.sentry).toBe(
            Boolean(flags.INLINED_SOCKET_CLI_SENTRY_BUILD),
          )
          expect(buildInfo.cdxgen).toEqual(expect.any(String))
          expect(buildInfo.synp).toEqual(expect.any(String))
          expect(buildInfo.homepage).toMatch(/^https:\/\//u)
          expect(buildInfo.sea).toBe('')
          expect(buildInfo.vitest).toBe(true)
          expect(buildInfo.hash).toBe(buildInfo.sameHash)
          expect(buildInfo.hash).toMatch(
            new RegExp(`:[0-9a-f]{8}${suffix}$`, 'u'),
          )
        } finally {
          await bundle.close()
        }
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
  )
})

describe('Rollup base configuration', () => {
  it('uses the supplied Babel plugin once and keeps the other plugin', async () => {
    const entry = '\0test-entry'
    const babel = {
      name: 'babel',
      transform: vi.fn((code: string, id: string) =>
        id === entry ? code.replace('original', 'transformed') : null,
      ),
    }
    const fixture = {
      name: 'test-entry',
      resolveId: (id: string) => (id === entry ? id : null),
      load: (id: string) => (id === entry ? 'export default "original"' : null),
    }
    const bundle = await rollup(
      baseConfig({ input: entry, plugins: [fixture, babel] }),
    )
    try {
      const { output } = await bundle.generate({ format: 'es' })
      expect(output[0].code).toContain('transformed')
      expect(babel.transform).toHaveBeenCalledTimes(1)
    } finally {
      await bundle.close()
    }
  })

  it('resolves a split URL require without changing the bundled value', async () => {
    const entry = '\0url-fixture'
    const fixture = {
      name: 'url-fixture',
      resolveId: (id: string) => (id === entry ? id : null),
      load: (id: string) =>
        id === entry
          ? `import { URL } from 'node:url'
           export default require('u' + 'rl').URL === URL`
          : null,
    }
    const bundle = await rollup(
      baseConfig({ input: entry, plugins: [fixture] }),
    )
    try {
      const { output } = await bundle.generate({ format: 'cjs' })
      const chunk = output[0]
      expect(chunk.code).not.toMatch(/require\(['"]u['"]\s*\+/u)
      const directory = await mkdtemp(path.join(os.tmpdir(), 'rollup-url-'))
      try {
        const built = path.join(directory, 'fixture.cjs')
        await writeFile(built, chunk.code)
        expect(createRequire(import.meta.url)(built)).toBe(true)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    } finally {
      await bundle.close()
    }
  })

  it('filters known build noise while preserving unresolved import warnings', () => {
    const { onwarn } = baseConfig()
    const warn = vi.fn()
    onwarn({ code: 'INVALID_ANNOTATION' }, warn)
    onwarn({ code: 'THIS_IS_UNDEFINED' }, warn)
    const unresolved = { code: 'UNRESOLVED_IMPORT', message: 'Missing module' }
    onwarn(unresolved, warn)
    expect(warn).toHaveBeenCalledExactlyOnceWith(unresolved)
  })
})
