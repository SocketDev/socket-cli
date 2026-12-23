import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { rollup } from 'rollup'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  includedModulesInventoryPlugin,
  writeCopiedPackageInventory,
} from '../../../../scripts/sea/rollup-provenance.mjs'

const patch = 'fixture patch\n'
const entrySource = "export { value } from './nested/value.mjs'\n"
const valueSource = 'export const value = 2\n'
const license = 'Fixture license text\n'
const notice = 'Fixture attribution\n'
const inventoryFile = 'THIRD-PARTY-NOTICES.json'

let root: string
let packageRoot: string
let entry: string

function digest(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

async function put(file: string, contents: string) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, contents)
}

beforeEach(async () => {
  root = await realpath(
    await mkdtemp(path.join(tmpdir(), 'socket-rollup-provenance-')),
  )
  packageRoot = path.join(
    root,
    'node_modules/.pnpm/fixture@1.0.0/node_modules/fixture',
  )
  entry = path.join(packageRoot, 'index.mjs')
  await Promise.all([
    put(entry, entrySource),
    put(path.join(packageRoot, 'nested/value.mjs'), valueSource),
    put(
      path.join(packageRoot, 'package.json'),
      '{"name":"fixture","version":"1.0.0","license":"MIT"}',
    ),
    put(path.join(packageRoot, 'LICENSE'), license),
    put(path.join(packageRoot, 'nested/NOTICE.txt'), notice),
    put(
      path.join(packageRoot, 'README.md'),
      'Package documentation, not a notice.',
    ),
    put(path.join(root, 'patches/fixture.patch'), patch),
    put(
      path.join(root, 'pnpm-lock.yaml'),
      `
lockfileVersion: '9.0'
packages:
  fixture@1.0.0:
    resolution: {integrity: sha512-example}
patchedDependencies:
  fixture@1.0.0:
    hash: ${digest(patch)}
    path: patches/fixture.patch
snapshots:
  fixture@1.0.0(peer@1.0.0): {}
  fixture@1.0.0(peer@2.0.0): {}
`,
    ),
  ])
})

afterEach(async () => {
  await rm(root, { force: true, recursive: true })
})

it('emits a deterministic inventory for the modules and legal documents in a Rollup bundle', async () => {
  const build = await rollup({
    input: entry,
    plugins: [includedModulesInventoryPlugin({ root })],
  })
  try {
    const { output } = await build.generate({ format: 'es' })
    const inventory = output.find(
      asset => asset.type === 'asset' && asset.fileName === inventoryFile,
    )
    if (inventory?.type !== 'asset') {
      throw new Error('Missing Rollup provenance inventory')
    }
    const { packages, ...summary } = JSON.parse(inventory.source.toString())
    expect(summary).toMatchObject({
      moduleCount: 2,
      obligations: [],
      packageCount: 1,
      sourceAuthentication: 'unverified',
    })
    expect(packages).toEqual([
      expect.objectContaining({
        name: 'fixture',
        version: '1.0.0',
        license: 'MIT',
        lockContext: expect.objectContaining({
          declaredLockIntegrity: 'sha512-example',
          normalizedInstalledInstance:
            'pnpm-virtual-store/fixture@1.0.0/node_modules/fixture',
          patch: expect.objectContaining({
            appliedSourceVerification: 'unverified',
            patchFileSha256: digest(patch),
            patchFileHashMatchesLock: true,
          }),
          snapshotAttribution: 'ambiguous-unverified',
          snapshotLocators: [
            'fixture@1.0.0(peer@1.0.0)',
            'fixture@1.0.0(peer@2.0.0)',
          ],
        }),
        modules: [
          expect.objectContaining({
            packagePath: 'index.mjs',
            sha256: digest(entrySource),
          }),
          expect.objectContaining({
            packagePath: 'nested/value.mjs',
            sha256: digest(valueSource),
          }),
        ],
        legalDocuments: [
          expect.objectContaining({
            packagePath: 'LICENSE',
            type: 'license',
            sha256: digest(license),
          }),
          expect.objectContaining({
            packagePath: 'nested/NOTICE.txt',
            type: 'notice',
            sha256: digest(notice),
          }),
        ],
      }),
    ])
    const documents = output.filter(
      asset =>
        asset.type === 'asset' &&
        asset.fileName.startsWith('third-party-notices/'),
    )
    expect(documents).toHaveLength(2)
    expect(documents.map(document => document.source.toString())).toEqual([
      license,
      notice,
    ])
    const repeated = await build.generate({ format: 'es' })
    expect(repeated.output).toEqual(output)
  } finally {
    await build.close()
  }
})

it('stages an inventory and reports missing license text and unowned bundled modules', async () => {
  await rm(path.join(packageRoot, 'LICENSE'))
  await rm(path.join(root, 'patches/fixture.patch'))
  await put(
    path.join(root, 'node_modules/unowned.mjs'),
    'export const data = 1\n',
  )
  await put(
    entry,
    entrySource + "export { data } from '../../../../unowned.mjs'\n",
  )
  const build = await rollup({
    input: entry,
    plugins: [includedModulesInventoryPlugin({ root, mode: 'stage' })],
  })
  const out = path.join(root, 'out')
  try {
    await build.write({ dir: out, format: 'es' })
    const inventory = JSON.parse(
      await readFile(path.join(out, inventoryFile), 'utf8'),
    )
    expect(inventory).toMatchObject({
      obligations: [
        { code: 'missing-license-text', package: 'fixture@1.0.0' },
        { code: 'unmapped-rollup-modules', count: 1 },
      ],
      packages: [
        {
          lockContext: {
            patch: { patchFileSha256: null, patchFileHashMatchesLock: false },
          },
        },
      ],
      unmappedModules: [
        {
          verification: 'unverified',
          path: expect.stringContaining('unowned.mjs'),
        },
      ],
    })
    const [document] = inventory.outputDocuments
    expect(await readFile(path.join(out, document.path), 'utf8')).toBe(notice)
  } finally {
    await build.close()
  }
})

it('distinguishes copied source bytes from generated files without a source match', async () => {
  const outputRoot = path.join(root, 'copied')
  const outputPackageRoot = path.join(outputRoot, 'package')
  await Promise.all([
    put(path.join(outputPackageRoot, 'index.mjs'), entrySource),
    put(path.join(outputPackageRoot, 'nested/generated.mjs'), valueSource),
  ])
  const inventory = await writeCopiedPackageInventory({
    bundleId: 'test-copied',
    inventoryFile,
    outputPackageRoot,
    outputRoot,
    packageName: 'fixture',
    packageRoot,
    root,
  })

  expect(inventory).toMatchObject({
    moduleCount: 2,
    packages: [
      {
        files: [
          {
            path: 'index.mjs',
            outputSha256: digest(entrySource),
            sourceSha256: digest(entrySource),
            verification: 'unverified',
          },
          {
            path: 'nested/generated.mjs',
            outputSha256: digest(valueSource),
            sourceSha256: null,
            verification: 'unverified',
          },
        ],
      },
    ],
    outputDocuments: [
      { package: 'fixture@1.0.0', sha256: digest(license) },
      { package: 'fixture@1.0.0', sha256: digest(notice) },
    ],
  })
  const bytes = await readFile(path.join(outputRoot, inventoryFile), 'utf8')
  expect(inventory.inventoryFile).toEqual({
    path: inventoryFile,
    sha256: digest(bytes),
  })
})

it('reports a source read failure when a staged file shadows a source directory', async () => {
  const outputRoot = path.join(root, 'copied')
  const outputPackageRoot = path.join(outputRoot, 'package')
  await put(path.join(outputPackageRoot, 'nested'), 'staged file')

  await expect(
    writeCopiedPackageInventory({
      bundleId: 'test-read-error',
      inventoryFile,
      outputPackageRoot,
      outputRoot,
      packageName: 'fixture',
      packageRoot,
      root,
    }),
  ).rejects.toMatchObject({ code: 'EISDIR' })
})

it.each(['external', 'pnpm content store'] as const)(
  'records a copied package from an %s installation',
  async location => {
    const external = await realpath(
      await mkdtemp(path.join(tmpdir(), 'external-fixture-')),
    )
    try {
      const fromStore = location === 'pnpm content store'
      const source = fromStore
        ? path.join(external, 'store', 'v11', 'links', 'fixture')
        : external
      await mkdir(source, { recursive: true })
      await cp(packageRoot, source, { recursive: true })
      const outputRoot = path.join(root, 'copied')
      const outputPackageRoot = path.join(outputRoot, 'package')
      await put(path.join(outputPackageRoot, 'index.mjs'), entrySource)

      const inventory = await writeCopiedPackageInventory({
        bundleId: 'external-package',
        inventoryFile,
        outputPackageRoot,
        outputRoot,
        packageName: 'fixture',
        packageRoot: source,
        root,
      })

      expect(inventory.packages).toMatchObject([
        {
          name: 'fixture',
          lockContext: {
            normalizedInstalledInstance: fromStore
              ? 'pnpm-content-store/links/fixture'
              : `external-store/${path.basename(external)}`,
            packageResolutionLocator: 'fixture@1.0.0',
          },
        },
      ])
    } finally {
      await rm(external, { recursive: true, force: true })
    }
  },
)

it('reports a patch read failure when the lockfile points to a directory', async () => {
  const patchPath = path.join(root, 'patches/fixture.patch')
  await rm(patchPath)
  await mkdir(patchPath)
  const build = await rollup({
    input: entry,
    plugins: [includedModulesInventoryPlugin({ root })],
  })
  try {
    await expect(build.generate({ format: 'es' })).rejects.toMatchObject({
      pluginCode: 'EISDIR',
    })
  } finally {
    await build.close()
  }
})

it.skipIf(process.platform === 'win32')(
  'records license symlinks without copying their targets',
  async () => {
    await rm(path.join(packageRoot, 'LICENSE'))
    const outside = path.join(root, 'outside.txt')
    await writeFile(outside, 'Outside the package')
    await symlink(outside, path.join(packageRoot, 'LICENSE'))
    const outputRoot = path.join(root, 'copied')
    const outputPackageRoot = path.join(outputRoot, 'package')
    await put(path.join(outputPackageRoot, 'index.mjs'), entrySource)
    const inventory = await writeCopiedPackageInventory({
      bundleId: 'test-links',
      inventoryFile,
      outputPackageRoot,
      outputRoot,
      packageName: 'fixture',
      packageRoot,
      root,
    })

    expect(inventory.obligations).toEqual([
      expect.objectContaining({ code: 'missing-license-text' }),
      expect.objectContaining({
        code: 'unresolved-license-symlink',
        paths: ['LICENSE'],
      }),
    ])
    expect(inventory.outputDocuments).toEqual([
      expect.objectContaining({ sha256: digest(notice) }),
    ])
  },
)

it('uses curated license text for bundled packages without a license file', async () => {
  const first = path.join(root, 'node_modules/x256/index.mjs')
  const second = path.join(root, 'node_modules/imurmurhash/index.mjs')
  const local = path.join(root, 'local.mjs')
  const unowned = path.join(root, 'node_modules/orphan.mjs')
  const anotherUnowned = path.join(root, 'node_modules/other.mjs')
  await Promise.all([
    put(first, 'export const color = 1\n'),
    put(second, 'export const hash = 2\n'),
    put(local, 'export const local = 3\n'),
    put(unowned, 'export const orphan = 4\n'),
    put(anotherUnowned, 'export const other = 5\n'),
    put(
      path.join(path.dirname(first), 'package.json'),
      '{"name":"x256","version":"0.0.2"}',
    ),
    put(
      path.join(path.dirname(second), 'package.json'),
      '{"name":"imurmurhash","version":"0.1.4"}',
    ),
    put(path.join(path.dirname(first), '.git/LICENSE'), 'Ignored metadata'),
    put(
      path.join(path.dirname(first), 'node_modules/LICENSE'),
      'Ignored dependency metadata',
    ),
    put(
      path.join(root, 'src/sea/licenses/core-third-party/x256-0.0.2-MIT.txt'),
      license,
    ),
    put(
      path.join(
        root,
        'src/sea/licenses/cdxgen-third-party/imurmurhash-0.1.4-MIT.txt',
      ),
      license,
    ),
    put(
      path.join(root, 'app.mjs'),
      [
        "export { color } from './node_modules/x256/index.mjs'",
        "export { hash } from './node_modules/imurmurhash/index.mjs'",
        "export { local } from './local.mjs'",
        "export { orphan } from './node_modules/orphan.mjs'",
        "export { other } from './node_modules/other.mjs'",
      ].join('\n'),
    ),
  ])
  const build = await rollup({
    input: path.join(root, 'app.mjs'),
    plugins: [includedModulesInventoryPlugin({ root })],
  })
  try {
    const { output } = await build.write({
      dir: path.join(root, 'dist'),
      format: 'es',
    })
    const inventory = output.find(
      asset => asset.type === 'asset' && asset.fileName === inventoryFile,
    )
    if (inventory?.type !== 'asset') {
      throw new Error('Missing Rollup provenance inventory')
    }
    const { obligations, packages, unmappedModules } = JSON.parse(
      inventory.source.toString(),
    )
    expect(packages.map((pkg: { name: string }) => pkg.name)).toEqual([
      'imurmurhash',
      'x256',
    ])
    expect(packages[1]).toMatchObject({
      lockContext: {
        normalizedInstalledInstance: 'repository/node_modules/x256',
        patch: null,
      },
      legalDocuments: [
        {
          sha256: digest(license),
          type: 'license',
          attributionInferredFrom: expect.any(String),
        },
      ],
    })
    expect(obligations).toEqual([
      expect.objectContaining({ code: 'inferred-copyright-attribution' }),
      expect.objectContaining({ code: 'unmapped-rollup-modules', count: 2 }),
    ])
    expect(
      unmappedModules.map((module: { path: string }) => module.path),
    ).toEqual([
      expect.stringContaining('orphan.mjs'),
      expect.stringContaining('other.mjs'),
    ])
  } finally {
    await build.close()
  }
})

it('rejects a lockfile without a package inventory', async () => {
  await put(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
  const build = await rollup({
    input: entry,
    plugins: [includedModulesInventoryPlugin({ root })],
  })
  try {
    await expect(build.generate({ format: 'es' })).rejects.toThrow(
      'does not contain a packages graph',
    )
  } finally {
    await build.close()
  }
})

it('deduplicates file URL aliases and skips modules supplied entirely by a loader', async () => {
  const app = path.join(root, 'app.mjs')
  const fileUrl = pathToFileURL(entry).href + '?fixture-export'
  const ephemeral = path.join(root, 'node_modules/generated-only.mjs')
  const virtualId = '\0fixture-virtual'
  const moduleSource = 'export const value = 2'
  await put(entry, moduleSource)
  await put(
    app,
    [
      'export { value as retained } from "./node_modules/.pnpm/fixture@1.0.0/node_modules/fixture/index.mjs"',
      'export { value as alias } from "fixture-alias"',
      'export { value as generated } from "fixture-generated"',
      'export { value as virtual } from "fixture-virtual"',
    ].join('\n'),
  )
  const build = await rollup({
    input: app,
    plugins: [
      {
        name: 'fixture-module-loader',
        resolveId(id) {
          if (id === 'fixture-alias') {
            return fileUrl
          }
          if (id === 'fixture-generated') {
            return ephemeral
          }
          if (id === 'fixture-virtual') {
            return virtualId
          }
          return undefined
        },
        load(id) {
          return id === fileUrl || id === ephemeral || id === virtualId
            ? moduleSource
            : undefined
        },
      },
      includedModulesInventoryPlugin({ root }),
    ],
  })
  try {
    const { output } = await build.generate({ format: 'es' })
    const inventory = output.find(
      asset => asset.type === 'asset' && asset.fileName === inventoryFile,
    )
    expect(inventory?.type).toBe('asset')
    if (inventory?.type === 'asset') {
      const data = JSON.parse(inventory.source.toString())
      expect(data.packages).toHaveLength(1)
      expect(data.packages[0]?.modules).toHaveLength(1)
      expect(data.unmappedModules).toEqual([])
    }
  } finally {
    await build.close()
  }
})

it('emits one copy of identical notice files that map to the same output path', async () => {
  const names = ['NOTICE.fixture A.txt', 'NOTICE.fixture+A.txt']
  await Promise.all(
    names.map(name => put(path.join(packageRoot, name), notice)),
  )
  const build = await rollup({
    input: entry,
    plugins: [includedModulesInventoryPlugin({ root })],
  })
  try {
    const { output } = await build.generate({ format: 'es' })
    expect(
      output.filter(asset => asset.fileName.includes('NOTICE.fixture_A.txt')),
    ).toHaveLength(1)
  } finally {
    await build.close()
  }
})

it.skipIf(process.platform === 'win32')(
  'records linked notices as obligations in a staged Rollup inventory',
  async () => {
    const noticePath = path.join(packageRoot, 'NOTICE.link')
    const outside = path.join(root, 'separate-notice.txt')
    await writeFile(outside, 'Separate attribution')
    await symlink(outside, noticePath)
    const build = await rollup({
      input: entry,
      plugins: [includedModulesInventoryPlugin({ root, mode: 'stage' })],
    })
    const out = path.join(root, 'out')
    try {
      await build.write({ dir: out, format: 'es' })
      const inventory = JSON.parse(
        await readFile(path.join(out, inventoryFile), 'utf8'),
      )
      expect(inventory.obligations).toContainEqual(
        expect.objectContaining({
          code: 'unresolved-license-symlink',
          package: 'fixture@1.0.0',
          paths: ['NOTICE.link'],
        }),
      )
      expect(inventory.outputDocuments).toHaveLength(2)
    } finally {
      await build.close()
    }
  },
)

it('reports unreadable package metadata during provenance generation', async () => {
  const manifest = path.join(packageRoot, 'package.json')
  await rm(manifest)
  await mkdir(manifest)
  const build = await rollup({
    input: entry,
    plugins: [includedModulesInventoryPlugin({ root })],
  })
  try {
    await expect(build.generate({ format: 'es' })).rejects.toMatchObject({
      code: 'PLUGIN_ERROR',
      pluginCode: 'EISDIR',
    })
  } finally {
    await build.close()
  }
})

it('rejects a bundled dependency whose on-disk path cannot be traversed', async ({
  onTestFinished,
}) => {
  const synthetic = path.join(root, 'node_modules', 'blocked', 'entry.mjs')
  const isSynthetic = (id: string) => path.resolve(id) === synthetic
  const original = fs.realpath.bind(fs)
  const denied = Object.assign(new Error('Access denied'), { code: 'EACCES' })
  const spy = vi
    .spyOn(fs, 'realpath')
    .mockImplementation((filename, options) =>
      typeof filename === 'string' && isSynthetic(filename)
        ? Promise.reject(denied)
        : original(filename, options),
    )
  onTestFinished(() => {
    spy.mockRestore()
  })
  const build = await rollup({
    input: synthetic,
    plugins: [
      {
        name: 'fixture-loader',
        resolveId(id) {
          return isSynthetic(id) ? id : undefined
        },
        load(id) {
          return isSynthetic(id) ? 'export const retained = 1' : undefined
        },
      },
      includedModulesInventoryPlugin({ root }),
    ],
  })
  try {
    await expect(build.generate({ format: 'es' })).rejects.toMatchObject({
      code: 'PLUGIN_ERROR',
      pluginCode: 'EACCES',
    })
  } finally {
    await build.close()
  }
})
