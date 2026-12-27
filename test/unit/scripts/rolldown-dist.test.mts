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

import { rolldown } from 'rolldown'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import baseConfig from '../../../.config/rolldown.base.config.mjs'
import createDistConfig, {
  copyPackageUrl,
} from '../../../.config/rolldown.dist.config.mjs'

describe('PackageURL build output', () => {
  let root: string
  let source: string
  let dist: string
  let destination: string

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'rolldown-dist-'))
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
  it('publishes the CLI and package manager shims from distinct entry points', async () => {
    const configs = await createDistConfig()
    const core = configs.find(config => typeof config.input === 'object')
    if (
      !core ||
      !Array.isArray(core.output) ||
      typeof core.input !== 'object'
    ) {
      throw new Error('Missing the main Rolldown bundle')
    }
    expect(core.input).toMatchObject({
      flags: expect.stringMatching(/src[\\/]flags\.mts$/u),
      spinner: expect.stringMatching(/src[\\/]utils[\\/]spinner\.mts$/u),
      utils: expect.stringMatching(/src[\\/]utils[\\/]logger\.mts$/u),
      cli: expect.stringMatching(/src\/cli\.mts$/u),
      constants: expect.stringMatching(/src\/constants\.mts$/u),
      'npm-cli': expect.stringMatching(/src\/npm-cli\.mts$/u),
      'npx-cli': expect.stringMatching(/src\/npx-cli\.mts$/u),
      'pnpm-cli': expect.stringMatching(/src\/pnpm-cli\.mts$/u),
      'yarn-cli': expect.stringMatching(/src\/yarn-cli\.mts$/u),
    })
    const output = core.output[0]
    const [launcher, vendor] = output.codeSplitting.groups
    expect(launcher.name).toBe('launcher')
    expect('/node_modules/meow/index.js').toMatch(launcher.test)
    expect('C:\\node_modules\\cross-spawn\\index.js').toMatch(launcher.test)
    expect('/node_modules/fixture/index.js').not.toMatch(launcher.test)
    expect(vendor.name).toBe('vendor')
    expect('/node_modules/fixture/index.js').toMatch(vendor.test)
    expect('/src/commands/fixture.mts').not.toMatch(vendor.test)
    expect(output.paths('packageurl-js')).toMatch(/^\.\/packageurl-js\//u)
    expect(output.paths('@socketregistry/packageurl-js')).toBe(
      output.paths('packageurl-js'),
    )
    expect(output.paths('node:fs')).toBe('node:fs')
  })

  it('bundles the local Blessed entry and keeps widget paths external', async () => {
    const configs = await createDistConfig()
    const widget = configs.find(
      config =>
        typeof config.input === 'object' &&
        'lib/widget/charts/bar' in config.input,
    )
    if (typeof widget?.external !== 'function') {
      throw new Error('Missing bundled chart configuration')
    }
    expect(widget.external('blessed', undefined, false)).toBe(false)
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
      flags: expect.stringMatching(/src[\\/]flags\.mts$/u),
      spinner: expect.stringMatching(/src[\\/]utils[\\/]spinner\.mts$/u),
      utils: expect.stringMatching(/src[\\/]utils[\\/]logger\.mts$/u),
      cli: expect.stringMatching(/src[\\/]cli\.mts$/u),
      constants: expect.stringMatching(/src[\\/]constants\.mts$/u),
    })
    expect(core?.output).toMatchObject([
      { sourcemap: false, codeSplitting: { groups: [{ name: 'vendor' }] } },
    ])
  } finally {
    vi.unstubAllEnvs()
  }
})

describe('Rolldown build metadata', () => {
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
      const root = await mkdtemp(path.join(os.tmpdir(), 'rolldown-metadata-'))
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
          vitest: process.env['VITEST'],
          basename: basename('/tmp/fixture'),
        }
        export default buildInfo
      `,
        )
        const bundle = await rolldown(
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
          expect(chunk?.imports).toEqual(['path'])
          const outputPath = path.join(root, 'bundle.cjs')
          if (!chunk) {
            throw new Error('Missing Rolldown output chunk')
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

describe('Rolldown base configuration', () => {
  it('runs a custom transform once on a virtual module', async () => {
    const entry = '\0test-entry'
    const custom = {
      name: 'custom',
      transform: {
        filter: { id: /test-entry$/u },
        handler: vi.fn((code: string) =>
          code.replace('original', 'transformed'),
        ),
      },
    }
    const fixture = {
      name: 'test-entry',
      resolveId: (id: string) => (id === entry ? id : null),
      load: (id: string) => (id === entry ? 'export default "original"' : null),
    }
    const bundle = await rolldown(
      baseConfig({ input: entry, plugins: [fixture, custom] }),
    )
    try {
      const { output } = await bundle.generate({ format: 'es' })
      expect(output[0].code).toContain('transformed')
      expect(custom.transform.handler).toHaveBeenCalledTimes(1)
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
    const bundle = await rolldown(
      baseConfig({ input: entry, plugins: [fixture] }),
    )
    try {
      const { output } = await bundle.generate({ format: 'cjs' })
      const chunk = output[0]
      expect(chunk.code).not.toMatch(/require\(['"]u['"]\s*\+/u)
      const directory = await mkdtemp(path.join(os.tmpdir(), 'rolldown-url-'))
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

  it('keeps legacy setters and URL calls out of the CLI dependencies', async () => {
    const entry = '/node_modules/meow/build/dependencies.js'
    const fixture = {
      name: 'meow-fixture',
      resolveId: (id: string) => (id === entry ? id : null),
      load: (id: string) =>
        id === entry
          ? 'builder.__proto__ = proto; export default url.parse(data.bugs).protocol'
          : null,
    }
    const bundle = await rolldown(
      baseConfig({ input: entry, plugins: [fixture] }),
    )
    try {
      const { output } = await bundle.generate({ format: 'es' })
      expect(output[0].code).toContain('Object.setPrototypeOf(builder, proto)')
      expect(output[0].code).toContain('.test(data.bugs.trim())')
      expect(output[0].code).not.toContain('url.parse')
    } finally {
      await bundle.close()
    }
  })
})
