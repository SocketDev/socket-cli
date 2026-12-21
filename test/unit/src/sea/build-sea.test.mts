import { createHash } from 'node:crypto'
import { promises as fs, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

import { describe, expect, it, onTestFinished, vi } from 'vitest'
import which from 'which'

import {
  digestTree,
  findNodeArchiveSha256,
  getSocketPatchPackageName,
  listThirdPartyArtifacts,
  main,
  normalizeTreeTimestamps,
  parseArgs,
  pinnedNode,
  readTarEntries,
  sha512IntegrityHex,
  stageCdxgenApi,
  stageNodeRuntime,
  stageSocketPatch,
} from '../../../../src/sea/build-sea.mts'
import { NODE_VERSION } from '../../../../src/sea/node-version.mts'
import { detectLinuxLibc } from '../../../../src/sea/paths/native-tools.mts'
import { validateNativeBinary } from '../../../../src/sea/stage/native-binary.mts'
import { digestVfs } from '../../../../src/sea/vfs-digest.mts'
import { spawn } from '../../../../src/utils/spawn.mts'

vi.mock('cross-spawn', { spy: true })

function tarEntry(name: string, bytes: Buffer): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100)
  header.write('0000644\0', 100, 8)
  header.write('0000000\0', 108, 8)
  header.write('0000000\0', 116, 8)
  header.write(bytes.length.toString(8).padStart(11, '0') + '\0', 124, 12)
  header.write('00000000000\0', 136, 12)
  header.fill(0x20, 148, 156)
  header[156] = '0'.charCodeAt(0)
  header.write('ustar\0', 257, 6)
  let checksum = 0
  for (const byte of header) {
    checksum += byte
  }
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8)
  const content = Buffer.alloc(Math.ceil(bytes.length / 512) * 512)
  bytes.copy(content)
  return Buffer.concat([header, content])
}

function socketPatchArchive(binary: Buffer): Buffer {
  return gzipSync(
    Buffer.concat([
      tarEntry('package/socket-patch', binary),
      tarEntry(
        'package/package.json',
        Buffer.from('{"name":"@socketsecurity/socket-patch-linux-x64"}'),
      ),
      Buffer.alloc(1024),
    ]),
  )
}

function nodeRuntimeArchive(
  entries = [
    ['node/bin/node', 'node executable'],
    ['node/LICENSE', 'Node license'],
    ['node/include/node.h', 'header'],
    ['node/lib/node.lib', 'library'],
  ],
): Buffer {
  return gzipSync(
    Buffer.concat([
      ...entries.map(([name, contents]) =>
        tarEntry(name, Buffer.from(contents)),
      ),
      Buffer.alloc(1024),
    ]),
  )
}

function linuxX64Elf(): Buffer {
  const bytes = Buffer.alloc(64)
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1], 0)
  bytes.writeUInt16LE(62, 18)
  return bytes
}

function sha512Sri(bytes: Buffer): string {
  return `sha512-${createHash('sha512').update(bytes).digest('base64')}`
}

function updateTarChecksum(header: Buffer): void {
  header.fill(0x20, 148, 156)
  let checksum = 0
  for (const byte of header) {
    checksum += byte
  }
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8)
}

const fetchCachedBytes = async (
  _url: string,
  _options: unknown,
  fetchBytes: () => Promise<Buffer>,
): Promise<Buffer> => await fetchBytes()
const skipReadmeUpdate = async (): Promise<void> => {}
const failIfReadmeUpdateRuns = async (): Promise<void> => {
  throw new Error('README update must not run for an unsupported target')
}

async function createCdxgenFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-cdxgen-stage-'))
  const packageRoot = path.join(root, 'node_modules/@cyclonedx/cdxgen')
  const repositoryRoot = path.join(root, 'repo')
  const stageRoot = path.join(root, 'stage')
  await fs.mkdir(path.join(packageRoot, 'data'), { recursive: true })
  await fs.mkdir(repositoryRoot, { recursive: true })
  await fs.mkdir(stageRoot, { recursive: true })
  await fs.writeFile(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({
      name: '@cyclonedx/cdxgen',
      version: '11.0.0',
      license: 'Apache-2.0',
    }),
  )
  await fs.writeFile(path.join(packageRoot, 'LICENSE'), 'cdxgen license')
  await fs.writeFile(path.join(packageRoot, 'lib-entry.js'), 'source')
  await fs.writeFile(path.join(packageRoot, 'data', 'ecosystems.json'), '{}')
  await fs.mkdir(path.join(packageRoot, 'data', 'templates'))
  await fs.writeFile(
    path.join(packageRoot, 'data', 'templates', 'sbom.json'),
    '{}',
  )
  await fs.writeFile(
    path.join(packageRoot, 'data', 'templates', 'README.md'),
    'upstream documentation',
  )
  await fs.writeFile(
    path.join(repositoryRoot, 'pnpm-lock.yaml'),
    'packages:\n  "@cyclonedx/cdxgen@11.0.0":\n    resolution:\n      integrity: sha512-abc\n',
  )
  return { packageRoot, repositoryRoot, root, stageRoot }
}

async function writeRollupPayload(
  payloadRoot: string,
  inventories: { notices?: string; sources?: string },
): Promise<void> {
  await fs.rm(payloadRoot, { recursive: true, force: true })
  await fs.mkdir(path.join(payloadRoot, 'lib/cli'), { recursive: true })
  await fs.writeFile(path.join(payloadRoot, 'lib/cli/index.js'), 'worker')
  if (inventories.notices !== undefined) {
    await fs.writeFile(
      path.join(payloadRoot, 'THIRD-PARTY-NOTICES.json'),
      inventories.notices,
    )
  }
  if (inventories.sources !== undefined) {
    await fs.writeFile(
      path.join(payloadRoot, 'ROLLUP-SOURCE-INVENTORY.json'),
      inventories.sources,
    )
  }
}

function fakeOverrides(stage: string) {
  const file = 'resources/optimize/index.json'
  const archive = 'resources/optimize/hasown-1.0.0-0123456789abcdef0123.tgz'
  mkdirSync(path.join(stage, 'resources/optimize'), { recursive: true })
  writeFileSync(path.join(stage, file), '[]')
  writeFileSync(path.join(stage, archive), 'archive')
  return {
    id: 'npm-overrides',
    file,
    count: 1,
    sha256: 'fixture',
    stagedFiles: new Set([file, archive]),
  }
}

async function createBuildFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-main-success-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  const output = path.join(root, 'out')
  const seaDirectory = path.join(root, 'sea')
  const runtimeDirectory = path.join(root, 'private-runtime')
  await fs.mkdir(runtimeDirectory)
  const nodeRuntime = path.join(runtimeDirectory, 'node')
  const nodeLicense = path.join(runtimeDirectory, 'node-LICENSE')
  const socketPatchPackage = path.join(
    root,
    'node_modules/@socketsecurity/socket-patch',
  )
  await fs.mkdir(seaDirectory)
  await fs.mkdir(socketPatchPackage, { recursive: true })
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({
      dependencies: { '@socketsecurity/socket-patch': '1.2.3' },
      devDependencies: { '@cyclonedx/cdxgen': '12.9.2', synp: '1.9.14' },
    }),
  )
  await fs.writeFile(
    path.join(socketPatchPackage, 'package.json'),
    JSON.stringify({
      name: '@socketsecurity/socket-patch',
      version: '1.2.3',
      license: 'MIT',
    }),
  )
  await fs.writeFile(
    path.join(root, 'pnpm-lock.yaml'),
    "  '@cyclonedx/cdxgen@12.9.2':\n    resolution: {integrity: sha512-EWpr4kyQHkh1S71cZvViO0vDo9h5unKilopK5gWIlTYpSmem1Ez+zC8QNzSVlteiES9o8QHcsb+Q4Bu4njA5pA==}\n  synp@1.9.14:\n    resolution: {integrity: sha512-0e4u7KtrCrMqvuXvDN4nnHSEQbPlONtJuoolRWzut0PfuT2mEOvIFnYFHEpn5YPIOv7S5Ubher0b04jmYRQOzQ==}\n",
  )
  await Promise.all(
    ['requirements.json', 'translations.json', 'LICENSE'].map(filename =>
      fs.writeFile(path.join(root, filename), filename),
    ),
  )
  await fs.writeFile(nodeRuntime, 'node executable')
  await fs.writeFile(nodeLicense, 'node license')

  const cdxgenApi = {
    packageName: '@cyclonedx/cdxgen',
    version: '12.9.2',
    declaredLockIntegrity: 'sha512-locked',
    license: 'Apache-2.0',
    digest: 'cdx-digest',
    sourceInventorySha256: 'source-digest',
    sourceModuleCount: 1,
    noticePackageCount: 0,
    licenseTextCount: 0,
    noticeTextCount: 0,
    obligationCount: 0,
    noticeDocuments: [],
  }
  const synpPayload = {
    packageName: 'synp',
    version: '1.9.14',
    license: 'MIT',
    integrity: 'synp-digest',
    noticeInventorySha256: 'notice-digest',
    noticeDocuments: [],
    noticePackageCount: 0,
    obligationCount: 0,
    fileCount: 1,
  }
  const uvPayload = {
    packageName: 'uv',
    version: '0.8.0',
    target: 'darwin-arm64' as const,
    sourceUrl: 'https://example.test/uv.tar.gz',
    declaredArchiveSha256: 'a'.repeat(64),
    binaryPath: 'tools/uv/uv',
    binarySha256: 'uv-digest',
    binarySize: 10,
    license: 'Apache-2.0',
    licenseFiles: [],
    noticeInventoryPath: 'tools/uv/THIRD-PARTY-NOTICES.json',
    noticeInventorySha256: 'uv-notice',
    noticeDocuments: [],
    noticeObligations: [],
    archive: 'uv.tar.gz',
  }
  const nodePayload = {
    file: 'tools/node/node',
    sha256: 'node-digest',
    size: 14,
  }
  const commands: string[] = []
  const options = {
    argv: [`--output-dir=${output}`],
    hostPlatform: 'darwin',
    hostArch: 'arm64',
    repositoryRoot: root,
    seaDirectory,
    readmeUpdateAlreadyDone: true,
    pinnedNode: async () => ({
      executable: nodeRuntime,
      licenseFile: nodeLicense,
      temporaryDirectory: runtimeDirectory,
    }),
    stageSocketPatch: async () => ({
      packageName: '@socketsecurity/socket-patch-darwin-arm64',
      integrity: 'sha512-patch',
      digest: 'patch-digest',
      license: 'MIT',
    }),
    stageCdxgenApi: async () => cdxgenApi,
    stageOverrides: fakeOverrides,
    stageSynp: async () => synpPayload,
    stageNodeRuntime: async () => nodePayload,
    stageSfw: fakeSfw,
    stageUv: async () => uvPayload,
    run: async (command, args, env) => {
      commands.push(`${command} ${args.join(' ')}`)
      if (env?.SOCKET_SEA_BUILD === 'true') {
        await fs.mkdir(path.dirname(env.SOCKET_SEA_DIST_DIR!), {
          recursive: true,
        })
        await fs.writeFile(path.join(env.SOCKET_SEA_DIST_DIR!, 'cli.js'), 'cli')
      }
      const archiveArgument = args.find(argument =>
        argument.endsWith('socket-vfs.zip'),
      )
      if (archiveArgument) {
        await fs.writeFile(archiveArgument, 'vfs archive')
      }
      if (args[0] === '--build-sea') {
        const config = JSON.parse(await fs.readFile(args[1]!, 'utf8')) as {
          output: string
        }
        await fs.writeFile(config.output, 'built SEA')
      }
    },
    archiveOutput: 'darwin',
    smokeTest: async () => {},
    digestVfs: () => 'vfs-digest',
    publish: async ({
      outputBinary,
      outputManifest,
      stagedBinary,
      stagedManifest,
    }) => {
      await fs.copyFile(stagedBinary, outputBinary)
      await fs.copyFile(stagedManifest, outputManifest)
    },
  } satisfies NonNullable<Parameters<typeof main>[0]>
  return { options, output, runtimeDirectory, commands }
}

describe('SEA build arguments and pinned artifact metadata', () => {
  it('prefers the CLI output directory over the environment setting', () => {
    expect(
      parseArgs(['--output-dir=artifacts/sea'], {
        SOCKET_CLI_SEA_OUTPUT_DIR: 'ignored-by-cli',
      }),
    ).toEqual({ outputDir: path.resolve('artifacts/sea') })
  })

  it('uses the output directory environment setting when no CLI override is passed', () => {
    expect(parseArgs([], { SOCKET_CLI_SEA_OUTPUT_DIR: 'custom/sea' })).toEqual({
      outputDir: path.resolve('custom/sea'),
    })
  })

  it('keeps the default output when passing only the argument separator', () => {
    expect(parseArgs(['--'], {})).toEqual(parseArgs([], {}))
  })

  it('requires a directory for an explicit output override', () => {
    expect(() => parseArgs(['--output-dir='], {})).toThrow(
      '--output-dir requires a directory',
    )
  })

  it('preserves additional equals signs in output directory values', () => {
    expect(parseArgs(['--output-dir=artifacts/sea=debug'], {})).toEqual({
      outputDir: path.resolve('artifacts/sea=debug'),
    })
  })

  it('rejects overrides of the pinned Node version and unknown options', () => {
    expect(() => parseArgs([`--node-version=${NODE_VERSION}`], {})).toThrow(
      'Unknown build option: --node-version',
    )
    expect(() => parseArgs(['--unknown=value'], {})).toThrow(
      'Unknown build option: --unknown=value',
    )
  })

  it('reports an invalid option and exits nonzero from the build entry point', async () => {
    const entry = fileURLToPath(
      new URL('../../../../src/sea/build-sea.mts', import.meta.url),
    )
    await expect(
      spawn(
        process.execPath,
        ['--experimental-strip-types', entry, '--not-a-build-option'],
        { stdio: 'pipe' },
      ),
    ).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining(
        'Unknown build option: --not-a-build-option',
      ),
    })
  })

  it('rejects unsupported hosts before updating release metadata', async () => {
    await expect(
      main({
        argv: [],
        hostPlatform: 'freebsd',
        hostArch: 'x64',
        updateReadme: failIfReadmeUpdateRuns,
      }),
    ).rejects.toThrow('SEA builds are unavailable on freebsd-x64')
  })

  it.each(['--platform=linux', '--arch=x64'])(
    'rejects the retired target flag %s',
    flag => {
      expect(() => parseArgs([flag], {})).toThrow('Unknown build option')
    },
  )

  it.each(['@cyclonedx/cdxgen', 'synp'])(
    'rejects a floating %s build dependency and releases the output lock',
    async dependency => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-package-pin-'))
      const output = path.join(root, 'out')
      try {
        const packageRoot = path.join(
          root,
          'node_modules/@socketsecurity/socket-patch',
        )
        await fs.mkdir(packageRoot, { recursive: true })
        await fs.writeFile(
          path.join(packageRoot, 'package.json'),
          JSON.stringify({
            name: '@socketsecurity/socket-patch',
            version: '1.0.0',
            license: 'MIT',
          }),
        )
        await fs.writeFile(
          path.join(root, 'package.json'),
          JSON.stringify({
            dependencies: { '@socketsecurity/socket-patch': '1.0.0' },
            devDependencies: {
              '@cyclonedx/cdxgen': '1.0.0',
              synp: '1.0.0',
              [dependency]: '^1.0.0',
            },
          }),
        )
        await expect(
          main({
            argv: [`--output-dir=${output}`],
            hostPlatform: 'darwin',
            hostArch: 'arm64',
            repositoryRoot: root,
            readmeUpdateAlreadyDone: true,
            pinnedNode: async () => ({
              executable: process.execPath,
              licenseFile: path.join(root, 'LICENSE'),
            }),
          }),
        ).rejects.toThrow(`${dependency} must have an exact version`)
        expect(await fs.readdir(output)).toEqual([])
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    },
  )

  it('rejects an invalid socket-patch package pin before acquiring the output lock', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-main-preflight-'))
    try {
      await fs.writeFile(
        path.join(root, 'package.json'),
        JSON.stringify({
          dependencies: { '@socketsecurity/socket-patch': '^1.2.3' },
        }),
      )
      await expect(
        main({
          argv: [`--output-dir=${path.join(root, 'out')}`],
          hostPlatform: process.platform,
          hostArch: process.arch,
          repositoryRoot: root,
          updateReadme: skipReadmeUpdate,
        }),
      ).rejects.toThrow('must have an exact semver version')
      await expect(fs.lstat(path.join(root, 'out'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('builds and publishes an artifact pair from the verified staged payloads', async () => {
    const { commands, options, output, runtimeDirectory } =
      await createBuildFixture()
    await main(options)
    expect(commands.some(command => command.startsWith('zip '))).toBe(true)
    expect(commands.some(command => command.startsWith('codesign '))).toBe(true)
    await expect(
      fs.readFile(path.join(output, 'socket-darwin-arm64'), 'utf8'),
    ).resolves.toBe('built SEA')
    const manifest = JSON.parse(
      await fs.readFile(
        path.join(output, 'socket-darwin-arm64.manifest.json'),
        'utf8',
      ),
    ) as { payloads: Array<{ id: string }> }
    expect(manifest.payloads).toContainEqual(
      expect.objectContaining({
        id: 'socket-patch',
        sha256: 'patch-digest',
        license: 'MIT',
      }),
    )
    expect(manifest.payloads.map(payload => payload.id)).toEqual(
      expect.arrayContaining(['uv', 'sfw', 'sfw-free', 'npm-overrides']),
    )
    await expect(fs.stat(runtimeDirectory)).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(
      fs.stat(path.join(output, '.socket-sea.lock')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects an archive outside the staged override list', async () => {
    const { options } = await createBuildFixture()
    await expect(
      main({
        ...options,
        stageOverrides(stage) {
          const payload = fakeOverrides(stage)
          writeFileSync(
            path.join(stage, 'resources/optimize/extra.tgz'),
            'extra',
          )
          return payload
        },
      }),
    ).rejects.toThrow('resources/optimize/extra.tgz')
  })

  it('starts other payload staging while the Node runtime is pending', async () => {
    const { options } = await createBuildFixture()
    let uvStarted = false
    await main({
      ...options,
      pinnedNode: async () => {
        await new Promise<void>(resolve => setImmediate(resolve))
        expect(uvStarted).toBe(true)
        return await options.pinnedNode()
      },
      stageUv: async () => {
        uvStarted = true
        return await options.stageUv()
      },
    })
  })

  it('cancels other downloads on the first staging failure', async () => {
    const { options, output } = await createBuildFixture()
    let markStarted!: () => void
    const started = new Promise<void>(resolve => {
      markStarted = resolve
    })
    let uvCancelled = false
    await expect(
      main({
        ...options,
        stageSocketPatch: async () => {
          await started
          throw new Error('socket patch failed')
        },
        stageUv: async (_stage, _platform, _arch, uvOptions) => {
          const { signal } = uvOptions ?? {}
          expect(signal).toBeInstanceOf(AbortSignal)
          markStarted()
          return await new Promise<never>((_resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => {
                uvCancelled = true
                reject(signal.reason)
              },
              { once: true },
            )
          })
        },
      }),
    ).rejects.toMatchObject({
      errors: [
        expect.objectContaining({
          message:
            'SEA preparation failed: socket-patch payload: socket patch failed',
        }),
      ],
    })
    expect(uvCancelled).toBe(true)
    expect(await fs.readdir(output)).toEqual([])
  })

  it('requires the license file from the staged Node runtime', async () => {
    const { options, output, runtimeDirectory } = await createBuildFixture()
    await fs.unlink(path.join(runtimeDirectory, 'node-LICENSE'))
    await expect(main(options)).rejects.toThrow(
      'Required SEA VFS runtime file is missing',
    )
    expect(await fs.readdir(output)).toEqual([])
  })

  it('rejects a staged Synp version with no lockfile integrity', async () => {
    const { options, output } = await createBuildFixture()
    const staged = await options.stageSynp()
    await expect(
      main({
        ...options,
        stageSynp: async () => ({ ...staged, version: '0.0.0-missing' }),
      }),
    ).rejects.toThrow('pnpm-lock.yaml has no integrity for synp@0.0.0-missing')
    expect(await fs.readdir(output)).toEqual([])
  })

  it.each([
    ['cli', 'Required SEA payload is missing or malformed: dist/cli.js'],
    ['zip', 'SEA VFS archive was not created or is empty'],
  ])(
    'rejects an incomplete %s build before publication',
    async (outputKind, message) => {
      const { options, output } = await createBuildFixture()
      await expect(
        main({
          ...options,
          run: async (command, args, env) => {
            if (
              outputKind === 'cli'
                ? env?.SOCKET_SEA_BUILD === 'true'
                : command === 'zip'
            ) {
              return
            }
            await options.run(command, args, env)
          },
        }),
      ).rejects.toThrow(message)
      expect(await fs.readdir(output)).toEqual([])
    },
  )

  it('does not publish a build when its inputs change during staging', async () => {
    const { options, output } = await createBuildFixture()
    await expect(
      main({
        ...options,
        smokeTest: async () => {
          await fs.appendFile(
            path.join(options.repositoryRoot, 'package.json'),
            '\n',
          )
        },
      }),
    ).rejects.toThrow('SEA build inputs changed during the build')
    expect(await fs.readdir(output)).toEqual([])
  })

  it('records the pinned Coana core in the standalone manifest when included', async () => {
    const { options, output } = await createBuildFixture()
    const archive = path.join(options.repositoryRoot, 'coana-core.tgz')
    const data = gzipSync(
      Buffer.concat([
        tarEntry('cli.mjs', Buffer.from('export {}')),
        tarEntry('cli-wrapper.mjs', Buffer.from('export {}')),
        Buffer.alloc(1024),
      ]),
    )
    const pin = {
      sha256: createHash('sha256').update(data).digest('hex'),
      size: data.length,
      version: '15.16.0',
    }
    const packagePath = path.join(options.repositoryRoot, 'package.json')
    const manifest = JSON.parse(await fs.readFile(packagePath, 'utf8'))
    manifest.socket = { build: { dependencies: { coana: pin } } }
    await Promise.all([
      fs.writeFile(packagePath, JSON.stringify(manifest)),
      fs.writeFile(archive, data),
    ])

    await main({
      ...options,
      env: { ...process.env, SOCKET_SEA_COANA_ARCHIVE: archive },
    })

    const manifestName = (await fs.readdir(output)).find(name =>
      name.endsWith('.json'),
    )
    expect(manifestName).toBeDefined()
    const release = JSON.parse(
      await fs.readFile(path.join(output, manifestName!), 'utf8'),
    )
    expect(release.payloads).toContainEqual(
      expect.objectContaining({
        id: 'coana-core',
        archiveSha256: pin.sha256,
        archiveSize: pin.size,
        entrypoint: 'tools/coana/cli-wrapper.mjs',
        version: pin.version,
      }),
    )
  })

  it('reports malformed installed metadata before locking or staging artifacts', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-main-metadata-'))
    const output = path.join(root, 'out')
    const packageRoot = path.join(
      root,
      'node_modules/@socketsecurity/socket-patch',
    )
    await fs.mkdir(packageRoot, { recursive: true })
    await fs.writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({
        dependencies: { '@socketsecurity/socket-patch': '1.2.3' },
      }),
    )
    await fs.writeFile(
      path.join(packageRoot, 'package.json'),
      JSON.stringify({
        name: '@socketsecurity/socket-patch',
        version: '1.2.2',
        license: 'MIT',
      }),
    )
    await expect(
      main({
        argv: [`--output-dir=${output}`],
        hostPlatform: 'darwin',
        hostArch: 'arm64',
        repositoryRoot: root,
        readmeUpdateAlreadyDone: true,
      }),
    ).rejects.toThrow('metadata does not match pinned version 1.2.3')
    await expect(fs.lstat(output)).rejects.toMatchObject({ code: 'ENOENT' })
    await fs.rm(root, { recursive: true, force: true })
  })

  it.each([
    {
      scenario: 'a package with the wrong installed name',
      packageMetadata: {
        name: '@socketsecurity/other-package',
        version: '1.2.3',
        license: 'MIT',
      },
      expected: 'metadata does not match pinned version',
    },
    {
      scenario: 'a package with no license declaration',
      packageMetadata: {
        name: '@socketsecurity/socket-patch',
        version: '1.2.3',
      },
      expected: 'does not declare a license',
    },
  ])(
    'rejects $scenario before acquiring the output lock',
    async ({ expected, packageMetadata }) => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), 'sea-main-preflight-'),
      )
      const output = path.join(root, 'out')
      const packageRoot = path.join(
        root,
        'node_modules/@socketsecurity/socket-patch',
      )
      await fs.mkdir(packageRoot, { recursive: true })
      await fs.writeFile(
        path.join(root, 'package.json'),
        JSON.stringify({
          dependencies: { '@socketsecurity/socket-patch': '1.2.3' },
        }),
      )
      await fs.writeFile(
        path.join(packageRoot, 'package.json'),
        JSON.stringify(packageMetadata),
      )

      try {
        await expect(
          main({
            argv: [`--output-dir=${output}`],
            hostPlatform: 'darwin',
            hostArch: 'arm64',
            repositoryRoot: root,
            readmeUpdateAlreadyDone: true,
            acquireLock: async () => {
              throw new Error('output lock should not be acquired')
            },
          }),
        ).rejects.toThrow(expected)
        await expect(fs.lstat(output)).rejects.toMatchObject({ code: 'ENOENT' })
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    },
  )

  it('creates the VFS archive with the Windows tar executable and fails preparation with named causes', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-main-windows-'))
    const output = path.join(root, 'out')
    const seaDirectory = path.join(root, 'sea')
    const nodeRuntime = path.join(root, 'node')
    const nodeLicense = path.join(root, 'node-LICENSE')
    const socketPatchPackage = path.join(
      root,
      'node_modules/@socketsecurity/socket-patch',
    )
    await fs.mkdir(seaDirectory)
    await fs.mkdir(socketPatchPackage, { recursive: true })
    await fs.writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({
        dependencies: { '@socketsecurity/socket-patch': '1.2.3' },
        devDependencies: { '@cyclonedx/cdxgen': '12.9.2', synp: '1.9.14' },
      }),
    )
    await fs.writeFile(
      path.join(socketPatchPackage, 'package.json'),
      JSON.stringify({
        name: '@socketsecurity/socket-patch',
        version: '1.2.3',
        license: 'MIT',
      }),
    )
    await fs.writeFile(
      path.join(root, 'pnpm-lock.yaml'),
      "  '@cyclonedx/cdxgen@12.9.2':\n    resolution: {integrity: sha512-EWpr4kyQHkh1S71cZvViO0vDo9h5unKilopK5gWIlTYpSmem1Ez+zC8QNzSVlteiES9o8QHcsb+Q4Bu4njA5pA==}\n  synp@1.9.14:\n    resolution: {integrity: sha512-0e4u7KtrCrMqvuXvDN4nnHSEQbPlONtJuoolRWzut0PfuT2mEOvIFnYFHEpn5YPIOv7S5Ubher0b04jmYRQOzQ==}\n",
    )
    await Promise.all(
      ['requirements.json', 'translations.json', 'LICENSE'].map(filename =>
        fs.writeFile(path.join(root, filename), filename),
      ),
    )
    await fs.writeFile(nodeRuntime, 'node executable')
    await fs.writeFile(nodeLicense, 'node license')
    const cdxgenApi = {
      packageName: '@cyclonedx/cdxgen',
      version: '12.9.2',
      declaredLockIntegrity: 'sha512-locked',
      license: 'Apache-2.0',
      digest: 'cdx-digest',
      sourceInventorySha256: 'source-digest',
      sourceModuleCount: 1,
      noticePackageCount: 0,
      licenseTextCount: 0,
      noticeTextCount: 0,
      obligationCount: 0,
      noticeDocuments: [],
    }
    const synpPayload = {
      packageName: 'synp',
      version: '1.9.14',
      license: 'MIT',
      integrity: 'synp-digest',
      noticeInventorySha256: 'notice-digest',
      noticeDocuments: [],
      noticePackageCount: 0,
      obligationCount: 0,
      fileCount: 1,
    }
    const uvPayload = {
      packageName: 'uv',
      version: '0.8.0',
      target: 'win32-x64' as const,
      sourceUrl: 'https://example.test/uv.zip',
      declaredArchiveSha256: 'a'.repeat(64),
      binaryPath: 'tools/uv/uv.exe',
      binarySha256: 'uv-digest',
      binarySize: 10,
      license: 'Apache-2.0',
      licenseFiles: [],
      noticeInventoryPath: 'tools/uv/THIRD-PARTY-NOTICES.json',
      noticeInventorySha256: 'uv-notice',
      noticeDocuments: [],
      noticeObligations: [],
      archive: 'uv.zip',
    }
    const nodePayload = {
      file: 'tools/node/node.exe',
      sha256: 'node-digest',
      size: 14,
    }
    const commands: Array<{ command: string; args: string[] }> = []
    await main({
      argv: [`--output-dir=${output}`],
      hostPlatform: 'win32',
      hostArch: 'x64',
      repositoryRoot: root,
      seaDirectory,
      readmeUpdateAlreadyDone: true,
      lockAlreadyAcquired: true,
      archiveOutput: 'win32',
      windowsTarPath: 'C:/Windows/System32/tar.exe',
      pinnedNode: async () => ({
        executable: nodeRuntime,
        licenseFile: nodeLicense,
      }),
      stageSocketPatch: async () => undefined,
      stageCdxgenApi: async () => cdxgenApi,
      stageOverrides: fakeOverrides,
      stageSynp: async () => synpPayload,
      stageNodeRuntime: async () => nodePayload,
      stageSfw: fakeSfw,
      stageUv: async () => uvPayload,
      run: async (command, args, env) => {
        commands.push({ command, args })
        if (env?.SOCKET_SEA_BUILD === 'true') {
          await fs.writeFile(
            path.join(env.SOCKET_SEA_DIST_DIR!, 'cli.js'),
            'cli',
          )
        }
        const archiveArgument = args.find(argument =>
          argument.endsWith('socket-vfs.zip'),
        )
        if (archiveArgument) {
          await fs.writeFile(archiveArgument, 'archive')
        }
        if (args[0] === '--build-sea') {
          const config = JSON.parse(await fs.readFile(args[1]!, 'utf8')) as {
            output: string
          }
          await fs.writeFile(config.output, 'built SEA')
        }
      },
      digestVfs: () => 'vfs-digest',
      smokeTest: async () => {},
      publish: async ({
        outputBinary,
        outputManifest,
        stagedBinary,
        stagedManifest,
      }) => {
        await fs.copyFile(stagedBinary, outputBinary)
        await fs.copyFile(stagedManifest, outputManifest)
      },
    })
    expect(
      commands.some(
        ({ args, command }) =>
          command === 'C:/Windows/System32/tar.exe' &&
          args[0] === '--format' &&
          args[1] === 'zip',
      ),
    ).toBe(true)

    const failedOutput = path.join(root, 'failed-output')
    const failureRoot = path.join(root, 'failed-repository')
    await fs.mkdir(
      path.join(failureRoot, 'node_modules/@socketsecurity/socket-patch'),
      { recursive: true },
    )
    await fs.writeFile(
      path.join(failureRoot, 'package.json'),
      JSON.stringify({
        dependencies: { '@socketsecurity/socket-patch': '1.2.3' },
        devDependencies: { '@cyclonedx/cdxgen': '12.9.2', synp: '1.9.14' },
      }),
    )
    await fs.writeFile(
      path.join(
        failureRoot,
        'node_modules/@socketsecurity/socket-patch/package.json',
      ),
      JSON.stringify({
        name: '@socketsecurity/socket-patch',
        version: '1.2.3',
        license: 'MIT',
      }),
    )
    await expect(
      main({
        argv: [`--output-dir=${failedOutput}`],
        hostPlatform: 'win32',
        hostArch: 'x64',
        repositoryRoot: failureRoot,
        seaDirectory,
        readmeUpdateAlreadyDone: true,
        lockAlreadyAcquired: true,
        pinnedNode: async () => ({
          executable: nodeRuntime,
          licenseFile: nodeLicense,
        }),
        stageSocketPatch: async () => {
          throw new Error('socket patch staging failed')
        },
        stageCdxgenApi: async () => {
          throw new Error('cdxgen staging failed')
        },
        stageSynp: async () => {
          throw new Error('synp staging failed')
        },
        stageNodeRuntime: async () => nodePayload,
        stageSfw: fakeSfw,
        stageUv: async () => uvPayload,
        run: async () => {},
      }),
    ).rejects.toMatchObject({
      message: 'One or more independent SEA payload preparation steps failed',
      errors: expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining(
            'socket-patch payload: socket patch staging failed',
          ),
        }),
        expect.objectContaining({
          message: expect.stringContaining(
            'cdxgen and synp payloads: cdxgen staging failed',
          ),
        }),
      ]),
    })
  }, 15_000)

  it('converts canonical SHA-512 integrity metadata to hex', () => {
    const bytes = Buffer.from('verified native artifact')
    const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`

    expect(sha512IntegrityHex(integrity)).toBe(
      createHash('sha512').update(bytes).digest('hex'),
    )
    expect(sha512IntegrityHex('sha1-not-sha512')).toBeUndefined()
    expect(sha512IntegrityHex('sha512-invalid')).toBeUndefined()
    expect(sha512IntegrityHex(`${integrity}-extra`)).toBeUndefined()
  })

  it('requires one exact Node checksum entry for the requested archive', () => {
    const digest = 'a'.repeat(64)
    expect(
      findNodeArchiveSha256(
        `# sums\n${digest.toUpperCase()}  *node-v27.tar.gz\n${'b'.repeat(64)}  other.tar.gz`,
        'node-v27.tar.gz',
      ),
    ).toBe(digest)
    expect(
      findNodeArchiveSha256(`${digest}  other.tar.gz`, 'node-v27.tar.gz'),
    ).toBeUndefined()
    expect(
      findNodeArchiveSha256(
        `${digest} node-v27.tar.gz\n${'b'.repeat(64)} *node-v27.tar.gz`,
        'node-v27.tar.gz',
      ),
    ).toBeUndefined()
  })

  it.each([
    [{ glibcVersionRuntime: '2.39' }, 'gnu'],
    [{}, 'musl'],
  ] as const)(
    'selects the Socket Patch Linux package from the runtime report',
    (header, suffix) => {
      const report = vi
        .spyOn(process.report, 'getReport')
        .mockReturnValue({ header })
      try {
        expect(
          getSocketPatchPackageName('linux', 'arm64', {
            libc: detectLinuxLibc(),
          }),
        ).toBe(`@socketsecurity/socket-patch-linux-arm64-${suffix}`)
      } finally {
        report.mockRestore()
      }
    },
  )

  it('selects platform package names and distinguishes Linux libc variants', () => {
    expect(getSocketPatchPackageName('linux', 'x64')).toBe(
      '@socketsecurity/socket-patch-linux-x64-gnu',
    )
    expect(getSocketPatchPackageName('linux', 'arm64', { libc: 'musl' })).toBe(
      '@socketsecurity/socket-patch-linux-arm64-musl',
    )
    expect(getSocketPatchPackageName('win32', 'x64')).toBe(
      '@socketsecurity/socket-patch-win32-x64',
    )
    expect(getSocketPatchPackageName('darwin', 'arm64')).toBe(
      '@socketsecurity/socket-patch-darwin-arm64',
    )
  })
})

describe('socket-patch release archive validation', () => {
  it('reads the pinned binary and package metadata from a valid tarball', () => {
    const binary = Buffer.from('native patch binary')
    const entries = readTarEntries(
      socketPatchArchive(binary),
      'package/socket-patch',
    )
    expect(entries.get('package/socket-patch')).toEqual(binary)
    expect(entries.get('package/package.json')?.toString()).toContain(
      '@socketsecurity/socket-patch-linux-x64',
    )
  })

  it('rejects unsupported, malformed, truncated, unexpected, and duplicate entries', () => {
    const wrongType = tarEntry('package/socket-patch', Buffer.from('binary'))
    wrongType[156] = '2'.charCodeAt(0)
    let checksum = 0
    wrongType.fill(0x20, 148, 156)
    for (const byte of wrongType.subarray(0, 512)) {
      checksum += byte
    }
    wrongType.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8)
    expect(() =>
      readTarEntries(
        gzipSync(Buffer.concat([wrongType, Buffer.alloc(1024)])),
        'package/socket-patch',
      ),
    ).toThrow('Unsupported socket-patch tar entry type')

    const malformedSize = tarEntry('package/socket-patch', Buffer.from('x'))
    malformedSize.write('0000000000x\0', 124, 12)
    expect(() =>
      readTarEntries(
        gzipSync(Buffer.concat([malformedSize, Buffer.alloc(1024)])),
        'package/socket-patch',
      ),
    ).toThrow('Malformed socket-patch tar entry size')

    const unexpected = gzipSync(
      Buffer.concat([
        tarEntry('package/other', Buffer.from('x')),
        Buffer.alloc(1024),
      ]),
    )
    expect(() => readTarEntries(unexpected, 'package/socket-patch')).toThrow(
      'Unexpected socket-patch tar entry',
    )

    const duplicate = gzipSync(
      Buffer.concat([
        tarEntry('package/socket-patch', Buffer.from('one')),
        tarEntry('package/socket-patch', Buffer.from('two')),
        tarEntry('package/package.json', Buffer.from('{}')),
        Buffer.alloc(1024),
      ]),
    )
    expect(() => readTarEntries(duplicate, 'package/socket-patch')).toThrow(
      'Duplicate socket-patch tar entry',
    )

    const truncatedEntry = tarEntry('package/socket-patch', Buffer.from('x'))
    truncatedEntry.write('00000004000\0', 124, 12)
    updateTarChecksum(truncatedEntry.subarray(0, 512))
    const truncatedArchive = gzipSync(
      Buffer.concat([truncatedEntry.subarray(0, 512), Buffer.alloc(1024)]),
    )
    expect(() =>
      readTarEntries(truncatedArchive, 'package/socket-patch'),
    ).toThrow('Truncated socket-patch tar entry')
  })

  it('requires both the target executable and package metadata', () => {
    const onlyBinary = gzipSync(
      Buffer.concat([
        tarEntry('package/socket-patch', Buffer.from('binary')),
        Buffer.alloc(1024),
      ]),
    )
    expect(() => readTarEntries(onlyBinary, 'package/socket-patch')).toThrow(
      'missing its executable or package metadata',
    )

    const onlyMetadata = gzipSync(
      Buffer.concat([
        tarEntry('package/package.json', Buffer.from('{}')),
        Buffer.alloc(1024),
      ]),
    )
    expect(() => readTarEntries(onlyMetadata, 'package/socket-patch')).toThrow(
      'missing its executable or package metadata',
    )
  })

  it('rejects tar headers with invalid checksums and incomplete archive blocks', () => {
    const invalidChecksum = tarEntry('package/socket-patch', Buffer.from('x'))
    invalidChecksum[0] = 'X'.charCodeAt(0)
    expect(() =>
      readTarEntries(
        gzipSync(Buffer.concat([invalidChecksum, Buffer.alloc(1024)])),
        'package/socket-patch',
      ),
    ).toThrow('Invalid socket-patch tar header checksum')

    expect(() =>
      readTarEntries(gzipSync(Buffer.from('partial')), 'binary'),
    ).toThrow()
  })
})

describe('socket-patch native architecture validation', () => {
  it('accepts supported Linux ELF, macOS Mach-O, and Windows PE architectures', () => {
    const linux = Buffer.alloc(64)
    linux.set([0x7f, 0x45, 0x4c, 0x46])
    linux[5] = 1
    linux.writeUInt16LE(62, 18)
    expect(() =>
      validateNativeBinary(linux, 'linux', 'x64', 'socket-patch'),
    ).not.toThrow()
    linux[5] = 2
    linux.writeUInt16BE(183, 18)
    expect(() =>
      validateNativeBinary(linux, 'linux', 'arm64', 'socket-patch'),
    ).not.toThrow()

    const darwin = Buffer.alloc(16)
    darwin.writeUInt32LE(0xfeedfacf, 0)
    darwin.writeUInt32LE(0x01000007, 4)
    expect(() =>
      validateNativeBinary(darwin, 'darwin', 'x64', 'socket-patch'),
    ).not.toThrow()
    darwin.writeUInt32LE(0xcffaedfe, 0)
    darwin.writeUInt32LE(0x0c000001, 4)
    expect(() =>
      validateNativeBinary(darwin, 'darwin', 'arm64', 'socket-patch'),
    ).not.toThrow()

    const windows = Buffer.alloc(80)
    windows.write('MZ', 0)
    windows.writeUInt32LE(64, 0x3c)
    windows.write('PE\0\0', 64)
    windows.writeUInt16LE(0x8664, 68)
    expect(() =>
      validateNativeBinary(windows, 'win32', 'x64', 'socket-patch'),
    ).not.toThrow()
    windows.writeUInt16LE(0xaa64, 68)
    expect(() =>
      validateNativeBinary(windows, 'win32', 'arm64', 'socket-patch'),
    ).not.toThrow()
  })

  it('rejects binaries with unsupported architecture metadata', () => {
    expect(() =>
      validateNativeBinary(Buffer.alloc(64), 'linux', 'x64', 'socket-patch'),
    ).toThrow('does not match target linux-x64')
    expect(() =>
      validateNativeBinary(Buffer.alloc(8), 'darwin', 'arm64', 'socket-patch'),
    ).toThrow('does not match target darwin-arm64')
    expect(() =>
      validateNativeBinary(Buffer.alloc(64), 'win32', 'arm64', 'socket-patch'),
    ).toThrow('does not match target win32-arm64')
  })
})

describe('SEA payload tree metadata', () => {
  it('hashes file paths, file contents, modes, and symlink targets deterministically', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-digest-tree-'))
    try {
      await fs.mkdir(path.join(root, 'nested'))
      await fs.writeFile(path.join(root, 'nested', 'payload.txt'), 'payload')
      await fs.symlink('nested/payload.txt', path.join(root, 'payload-link'))

      const first = await digestTree(root)
      expect(first).toMatch(/^[a-f0-9]{64}$/)
      expect(await digestTree(root)).toBe(first)

      if (process.platform !== 'win32') {
        await fs.chmod(path.join(root, 'nested', 'payload.txt'), 0o755)
        expect(await digestTree(root)).not.toBe(first)
      }
      await fs.writeFile(path.join(root, 'nested', 'payload.txt'), 'changed')
      expect(await digestTree(root)).not.toBe(first)
      await fs.writeFile(path.join(root, 'nested', 'payload.txt'), 'payload')
      await fs.unlink(path.join(root, 'payload-link'))
      await fs.symlink('nested/other.txt', path.join(root, 'payload-link'))
      expect(await digestTree(root)).not.toBe(first)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')(
    'rejects a Unix socket in the staged and runtime payload digests',
    async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-socket-'))
      const server = createServer()
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject).listen(path.join(root, 'ipc'), resolve)
        })
        await expect(digestTree(root)).rejects.toThrow(
          'Unsupported non-file SEA payload entry',
        )
        expect(() => digestVfs(root, ['ipc'])).toThrow(
          'Unexpected VFS entry ipc',
        )
      } finally {
        if (server.listening) {
          await new Promise<void>(resolve => server.close(() => resolve()))
        }
        await fs.rm(root, { force: true, recursive: true })
      }
    },
  )

  it('rejects an empty payload directory', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-empty-tree-'))
    try {
      await expect(digestTree(root)).rejects.toThrow(
        'Required SEA payload directory is empty',
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('collects notice inventories and documents in sorted VFS path order', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-notices-'))
    try {
      await fs.mkdir(path.join(root, 'nested', 'third-party-notices'), {
        recursive: true,
      })
      await fs.writeFile(path.join(root, 'THIRD-PARTY-NOTICES.json'), '{}')
      await fs.writeFile(
        path.join(root, 'THIRD-PARTY-NOTICES-native.json'),
        '{"native":true}',
      )
      await fs.writeFile(
        path.join(root, 'nested', 'third-party-notices', 'LICENSE.txt'),
        'license text',
      )
      await fs.writeFile(path.join(root, 'ordinary.txt'), 'ignored')

      const result = await listThirdPartyArtifacts(root, '/payload')
      expect(result.inventories.map(item => item.path)).toEqual([
        '/payload/THIRD-PARTY-NOTICES-native.json',
        '/payload/THIRD-PARTY-NOTICES.json',
      ])
      expect(result.documents.map(item => item.path)).toEqual([
        '/payload/nested/third-party-notices/LICENSE.txt',
      ])
      expect(result.inventories[0]?.sha256).toBe(
        createHash('sha256').update('{"native":true}').digest('hex'),
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('normalizes nested files and directories to a reproducible timestamp', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-normalize-'))
    try {
      const nested = path.join(root, 'nested')
      const file = path.join(nested, 'payload.txt')
      await fs.mkdir(nested)
      await fs.writeFile(file, 'payload')
      await fs.utimes(file, new Date('2024-01-01'), new Date('2024-01-01'))

      await normalizeTreeTimestamps(root)

      const expectedTime = Date.UTC(1980, 0, 1)
      expect((await fs.stat(file)).mtimeMs).toBe(expectedTime)
      expect((await fs.stat(nested)).mtimeMs).toBe(expectedTime)
      expect((await fs.stat(root)).mtimeMs).toBe(expectedTime)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('rejects symlinks in the cdxgen archive before changing timestamps', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-normalize-link-'))
    try {
      const target = path.join(root, 'target.txt')
      const link = path.join(root, 'link.txt')
      await fs.writeFile(target, 'payload')
      await fs.symlink('target.txt', link)

      await expect(normalizeTreeTimestamps(root)).rejects.toThrow(
        'Unsupported cdxgen payload entry',
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

describe('Node runtime payload staging', () => {
  it('rejects malformed Node runtime targets before downloading checksums', async () => {
    await expect(
      pinnedNode('linux', {
        download: async () => {
          throw new Error('unexpected download')
        },
      }),
    ).rejects.toThrow('Invalid Node runtime target')
  })

  it('rejects a verified runtime with no license and cleans its private extraction', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'sea-node-no-license-'),
    )
    const archive = Buffer.from('verified fixture')
    const hash = createHash('sha256').update(archive).digest('hex')
    try {
      await expect(
        pinnedNode('win-x64', {
          cacheRoot: root,
          cachedDownload: fetchCachedBytes,
          download: async url =>
            url.endsWith('SHASUMS256.txt')
              ? Buffer.from(`${hash}  node-v${NODE_VERSION}-win-x64.zip\n`)
              : archive,
          extract: async ({ owned }) => {
            await fs.writeFile(
              path.join(owned, 'node.exe'),
              'fixture executable',
            )
          },
        }),
      ).rejects.toThrow('did not contain its root LICENSE')
      expect(
        await fs.readdir(path.join(root, NODE_VERSION, 'win-x64')),
      ).toEqual([])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('copies the selected Node executable and records its digest and size', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-node-stage-'))
    try {
      const executable = path.join(root, 'node-source')
      const stage = path.join(root, 'stage')
      const bytes = Buffer.from('native Node runtime bytes')
      await fs.writeFile(executable, bytes)

      const result = await stageNodeRuntime(stage, 'linux', executable)

      expect(result).toMatchObject({
        file: 'tools/node/node',
        sha256: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
      })
      await expect(fs.readFile(path.join(stage, result.file))).resolves.toEqual(
        bytes,
      )
      await expect(
        fs.readFile(path.join(stage, 'tools/node/node.sha256'), 'utf8'),
      ).resolves.toBe(`${result.sha256}\n`)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('verifies, extracts, and atomically caches the pinned Node runtime', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-pinned-node-'))
    const archiveBytes = Buffer.from('verified pinned Node archive')
    const archiveName = `node-v${NODE_VERSION}-linux-x64.tar.gz`
    const archiveHash = createHash('sha256').update(archiveBytes).digest('hex')
    const download = async (url: string) =>
      url.endsWith('SHASUMS256.txt')
        ? Buffer.from(`${archiveHash}  ${archiveName}\n`)
        : archiveBytes
    let cachedDownloadCount = 0
    const cachedDownload = async (_url, _options, fetchBytes) => {
      cachedDownloadCount += 1
      return await fetchBytes()
    }
    const extract = async ({ owned }: { owned: string }) => {
      await fs.mkdir(path.join(owned, 'bin'), { recursive: true })
      await fs.writeFile(path.join(owned, 'bin/node'), 'node executable')
      await fs.writeFile(path.join(owned, 'LICENSE'), 'Node license')
    }

    try {
      const first = await pinnedNode('linux-x64', {
        cacheRoot: path.join(root, 'cache'),
        download,
        cachedDownload,
        extract,
      })
      expect(first.temporaryDirectory).toBeUndefined()
      await expect(fs.readFile(first.executable, 'utf8')).resolves.toBe(
        'node executable',
      )
      expect(await fs.readFile(first.licenseFile, 'utf8')).toBe('Node license')

      const second = await pinnedNode('linux-x64', {
        cacheRoot: path.join(root, 'cache'),
        download,
        cachedDownload,
        extract,
      })
      expect(second).toEqual(first)
      expect(cachedDownloadCount).toBe(2)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it.skipIf(
    process.platform !== 'win32' &&
      (!which.sync('powershell', { nothrow: true }) ||
        !which.sync('zip', { nothrow: true })),
  )(
    'extracts the official Windows ZIP layout from a cache path with spaces',
    async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea node zip '))
      onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
      const name = `node-v${NODE_VERSION}-win-x64`
      const packageRoot = path.join(root, name)
      await fs.mkdir(packageRoot)
      await Promise.all([
        fs.writeFile(path.join(packageRoot, 'node.exe'), 'fixture executable'),
        fs.writeFile(path.join(packageRoot, 'LICENSE'), 'fixture license'),
      ])
      const archive = name + '.zip'
      await (process.platform === 'win32'
        ? spawn(
            path.join(process.env['SystemRoot']!, 'System32', 'tar.exe'),
            ['-a', '-cf', archive, name],
            { cwd: root, stdio: 'pipe' },
          )
        : spawn('zip', ['-qr', archive, name], { cwd: root, stdio: 'pipe' }))
      const bytes = await fs.readFile(path.join(root, archive))
      const hash = createHash('sha256').update(bytes).digest('hex')

      const runtime = await pinnedNode('win-x64', {
        cacheRoot: path.join(root, 'runtime cache'),
        cachedDownload: fetchCachedBytes,
        download: async url =>
          url.endsWith('SHASUMS256.txt')
            ? Buffer.from(`${hash}  ${archive}\n`)
            : bytes,
      })
      expect(runtime.temporaryDirectory).toBeUndefined()
      await expect(fs.readFile(runtime.executable, 'utf8')).resolves.toBe(
        'fixture executable',
      )
      await expect(fs.readFile(runtime.licenseFile, 'utf8')).resolves.toBe(
        'fixture license',
      )
    },
    15_000,
  )

  it('asks PowerShell to unpack a Windows archive and copies the executable and license', async ({
    onTestFinished,
  }) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket Windows runtime '),
    )
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
    const name = `node-v${NODE_VERSION}-win-x64`
    const archive = name + '.zip'
    const bytes = Buffer.from('fixture zip')
    const hash = createHash('sha256').update(bytes).digest('hex')
    const crossSpawn = await import('cross-spawn')
    const { default: original } =
      await vi.importActual<typeof crossSpawn>('cross-spawn')
    const spawnCommand = vi
      .mocked(crossSpawn.default)
      .mockImplementation((command, args, options) => {
        if (command !== 'powershell') {
          return original(command, args, options)
        }
        expect(args?.slice(0, 2)).toEqual(['-NoProfile', '-Command'])
        const destinations = args?.[2]?.match(
          /ExtractToDirectory\('([^']+)', '([^']+)'\)/u,
        )
        expect(destinations?.[1]).toMatch(/win-x64\.zip$/u)
        const extracted = destinations?.[2]
        expect(extracted).toBeDefined()
        const script = `
        const fs = require('node:fs');
        const path = require('node:path');
        const dir = path.join(process.argv[1], process.argv[2]);
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'node.exe'), 'fixture exe');
        fs.writeFileSync(path.join(dir, 'LICENSE'), 'fixture license');
      `
        return original(
          process.execPath,
          ['-e', script, extracted!, name],
          options,
        )
      })
    onTestFinished(() => spawnCommand.mockRestore())
    const result = await pinnedNode('win-x64', {
      cacheRoot: path.join(root, 'cache'),
      cachedDownload: fetchCachedBytes,
      download: async url =>
        url.endsWith('SHASUMS256.txt')
          ? Buffer.from(`${hash}  ${archive}\n`)
          : bytes,
    })
    await expect(fs.readFile(result.executable, 'utf8')).resolves.toBe(
      'fixture exe',
    )
    await expect(fs.readFile(result.licenseFile, 'utf8')).resolves.toBe(
      'fixture license',
    )
  })

  it('extracts the official Unix archive layout and promotes runtime directories', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'sea-node-tar-layout-'),
    )
    const archiveBytes = nodeRuntimeArchive()
    const archiveName = `node-v${NODE_VERSION}-linux-x64.tar.gz`
    const archiveHash = createHash('sha256').update(archiveBytes).digest('hex')
    const download = async (url: string) =>
      url.endsWith('SHASUMS256.txt')
        ? Buffer.from(`${archiveHash}  ${archiveName}\n`)
        : archiveBytes

    try {
      const runtime = await pinnedNode('linux-x64', {
        cacheRoot: path.join(root, 'cache'),
        download,
        cachedDownload: fetchCachedBytes,
      })

      expect(runtime.temporaryDirectory).toBeUndefined()
      await expect(fs.readFile(runtime.executable, 'utf8')).resolves.toBe(
        'node executable',
      )
      await expect(fs.readFile(runtime.licenseFile, 'utf8')).resolves.toBe(
        'Node license',
      )
      await expect(
        fs.readFile(
          path.join(path.dirname(runtime.executable), '../include/node.h'),
          'utf8',
        ),
      ).resolves.toBe('header')
      await expect(
        fs.readFile(
          path.join(path.dirname(runtime.executable), '../lib/node.lib'),
          'utf8',
        ),
      ).resolves.toBe('library')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  }, 15_000)

  it('propagates a failed rename during Unix extraction and removes the private tree', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'sea-node-rename-fail-'),
    )
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
    const archive = nodeRuntimeArchive()
    const digest = createHash('sha256').update(archive).digest('hex')
    const failure = Object.assign(new Error('Could not move extracted bin'), {
      code: 'EACCES',
    })
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(failure)
    try {
      await expect(
        pinnedNode('linux-x64', {
          cacheRoot: root,
          cachedDownload: fetchCachedBytes,
          download: async url =>
            url.endsWith('SHASUMS256.txt')
              ? Buffer.from(
                  `${digest}  node-v${NODE_VERSION}-linux-x64.tar.gz\n`,
                )
              : archive,
        }),
      ).rejects.toBe(failure)
      await expect(
        fs.readdir(path.join(root, NODE_VERSION, 'linux-x64')),
      ).resolves.toEqual([])
    } finally {
      rename.mockRestore()
    }
  }, 15_000)

  it.each([
    {
      entries: [['node/LICENSE', 'Node license']],
      message: 'did not contain expected executable',
      scenario: 'an archive without the Node executable',
    },
    {
      entries: [['node/bin/node', 'node executable']],
      message: 'ENOENT',
      scenario: 'an archive without the Node license',
    },
  ])(
    'rejects $scenario after integrity verification',
    async ({ entries, message }) => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), 'sea-node-invalid-layout-'),
      )
      const archiveBytes = nodeRuntimeArchive(entries)
      const archiveName = `node-v${NODE_VERSION}-linux-x64.tar.gz`
      const archiveHash = createHash('sha256')
        .update(archiveBytes)
        .digest('hex')
      const download = async (url: string) =>
        url.endsWith('SHASUMS256.txt')
          ? Buffer.from(`${archiveHash}  ${archiveName}\n`)
          : archiveBytes

      try {
        await expect(
          pinnedNode('linux-x64', {
            cacheRoot: path.join(root, 'cache'),
            download,
            cachedDownload: fetchCachedBytes,
          }),
        ).rejects.toThrow(message)
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    },
  )

  it('rejects archive bytes that do not match the official Node checksum', async () => {
    const archiveBytes = Buffer.from('wrong archive bytes')
    const archiveName = `node-v${NODE_VERSION}-linux-x64.tar.gz`
    const download = async (url: string) =>
      url.endsWith('SHASUMS256.txt')
        ? Buffer.from(`${'a'.repeat(64)}  ${archiveName}\n`)
        : archiveBytes
    await expect(
      pinnedNode('linux-x64', {
        download,
        cachedDownload: fetchCachedBytes,
      }),
    ).rejects.toThrow('failed official SHASUMS256.txt verification')
  })

  it('rejects a checksum manifest without one exact archive entry', async () => {
    const archiveName = `node-v${NODE_VERSION}-linux-x64.tar.gz`
    const download = async () =>
      Buffer.from(
        `${'a'.repeat(64)} other.tar.gz\n${'b'.repeat(64)} *${archiveName}\n${'c'.repeat(64)} ${archiveName}\n`,
      )

    await expect(pinnedNode('linux-x64', { download })).rejects.toThrow(
      'has no unique valid archive entry',
    )
  })

  it.each([false, true])(
    'uses a private extraction when the cached tree is invalid (empty=%s)',
    async empty => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), 'sea-node-corrupt-cache-'),
      )
      const archiveBytes = Buffer.from('verified pinned Node archive')
      const archiveName = `node-v${NODE_VERSION}-linux-x64.tar.gz`
      const archiveHash = createHash('sha256')
        .update(archiveBytes)
        .digest('hex')
      const cache = path.join(root, NODE_VERSION, 'linux-x64', archiveHash)
      await fs.mkdir(path.join(cache, 'bin'), { recursive: true })
      if (!empty) {
        await fs.writeFile(path.join(cache, 'bin/node'), 'tampered node')
        await fs.writeFile(path.join(cache, 'LICENSE'), 'tampered license')
      }

      try {
        const result = await pinnedNode('linux-x64', {
          cacheRoot: root,
          download: async url =>
            url.endsWith('SHASUMS256.txt')
              ? Buffer.from(`${archiveHash}  ${archiveName}\n`)
              : archiveBytes,
          cachedDownload: fetchCachedBytes,
          extract: async ({ owned }) => {
            await fs.mkdir(path.join(owned, 'bin'), { recursive: true })
            await fs.writeFile(path.join(owned, 'bin/node'), 'verified node')
            await fs.writeFile(path.join(owned, 'LICENSE'), 'verified license')
          },
        })

        expect(result.temporaryDirectory).toBeDefined()
        await expect(fs.readFile(result.executable, 'utf8')).resolves.toBe(
          'verified node',
        )
        if (empty) {
          await expect(fs.readdir(path.join(cache, 'bin'))).resolves.toEqual([])
        } else {
          await expect(
            fs.readFile(path.join(cache, 'bin/node'), 'utf8'),
          ).resolves.toBe('tampered node')
        }
        await fs.rm(result.temporaryDirectory!, {
          recursive: true,
          force: true,
        })
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    },
  )

  it('does not follow a symlink at the verified Node cache path', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'sea-node-cache-link-'),
    )
    const archiveBytes = Buffer.from('verified pinned Node archive')
    const archiveName = `node-v${NODE_VERSION}-linux-x64.tar.gz`
    const archiveHash = createHash('sha256').update(archiveBytes).digest('hex')
    const cache = path.join(root, NODE_VERSION, 'linux-x64', archiveHash)
    const outside = path.join(root, 'outside')
    await fs.mkdir(path.dirname(cache), { recursive: true })
    await fs.mkdir(outside)
    await fs.writeFile(path.join(outside, 'marker'), 'outside')
    await fs.symlink(outside, cache, 'dir')

    try {
      const result = await pinnedNode('linux-x64', {
        cacheRoot: root,
        download: async url =>
          url.endsWith('SHASUMS256.txt')
            ? Buffer.from(`${archiveHash}  ${archiveName}\n`)
            : archiveBytes,
        cachedDownload: fetchCachedBytes,
        extract: async ({ owned }) => {
          await fs.mkdir(path.join(owned, 'bin'), { recursive: true })
          await fs.writeFile(path.join(owned, 'bin/node'), 'verified node')
          await fs.writeFile(path.join(owned, 'LICENSE'), 'verified license')
        },
      })

      expect(result.temporaryDirectory).toBeDefined()
      await expect(
        fs.readFile(path.join(outside, 'marker'), 'utf8'),
      ).resolves.toBe('outside')
      await fs.rm(result.temporaryDirectory!, { recursive: true, force: true })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('cleans the private extraction when promoting it to cache fails', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-promote-error-'))
    const archive = Buffer.from('verified archive')
    const digest = createHash('sha256').update(archive).digest('hex')
    const error = Object.assign(new Error('read only cache'), { code: 'EROFS' })
    try {
      await expect(
        pinnedNode('win-x64', {
          cacheRoot: root,
          cachedDownload: fetchCachedBytes,
          download: async url =>
            url.endsWith('SHASUMS256.txt')
              ? Buffer.from(`${digest}  node-v${NODE_VERSION}-win-x64.zip\n`)
              : archive,
          extract: async ({ owned }) => {
            await Promise.all(
              ['node.exe', 'LICENSE'].map(name =>
                fs.writeFile(path.join(owned, name), name),
              ),
            )
          },
          rename: async () => {
            throw error
          },
        }),
      ).rejects.toBe(error)
      expect(
        await fs.readdir(path.join(root, NODE_VERSION, 'win-x64')),
      ).toEqual([])
    } finally {
      await fs.rm(root, { force: true, recursive: true })
    }
  })

  it.each(['cache inaccessible', 'promoted executable missing'] as const)(
    'cleans a Node runtime staging failure when %s',
    async failure => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), 'sea-node-stage-error-'),
      )
      onTestFinished(() => fs.rm(root, { force: true, recursive: true }))
      const archive = Buffer.from('fixture Node archive')
      const digest = createHash('sha256').update(archive).digest('hex')
      const cache = path.join(root, NODE_VERSION, 'win-x64', digest)
      const inaccessible = Object.assign(new Error('Cache inaccessible'), {
        code: 'EACCES',
      })
      const lstat = fs.lstat.bind(fs)
      const inspect = vi
        .spyOn(fs, 'lstat')
        .mockImplementation((filename, options) => {
          if (failure === 'cache inaccessible' && filename === cache) {
            return Promise.reject(inaccessible)
          }
          return lstat(filename, options)
        })
      onTestFinished(() => {
        inspect.mockRestore()
      })
      const staging = pinnedNode('win-x64', {
        cacheRoot: root,
        cachedDownload: fetchCachedBytes,
        download: async url =>
          url.endsWith('SHASUMS256.txt')
            ? Buffer.from(`${digest}  node-v${NODE_VERSION}-win-x64.zip\n`)
            : archive,
        extract: async ({ owned }) => {
          await Promise.all([
            fs.writeFile(path.join(owned, 'node.exe'), 'verified node'),
            fs.writeFile(path.join(owned, 'LICENSE'), 'verified license'),
          ])
        },
        rename: async (from, to) => {
          await fs.rename(from, to)
          await fs.unlink(path.join(to, 'node.exe'))
        },
      })
      if (failure === 'cache inaccessible') {
        await expect(staging).rejects.toBe(inaccessible)
        expect(await fs.readdir(path.dirname(cache))).toEqual([])
      } else {
        await expect(staging).rejects.toThrow(
          'did not produce expected executable',
        )
        expect(await fs.readdir(path.dirname(cache))).toEqual([digest])
      }
    },
  )

  it('uses the matching cache when another build wins the promotion race', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-node-race-hit-'))
    const archiveBytes = Buffer.from('verified pinned Node archive')
    const archiveName = `node-v${NODE_VERSION}-linux-x64.tar.gz`
    const archiveHash = createHash('sha256').update(archiveBytes).digest('hex')
    const cache = path.join(root, NODE_VERSION, 'linux-x64', archiveHash)
    const populateVerifiedTree = async (directory: string) => {
      await fs.mkdir(path.join(directory, 'bin'), { recursive: true })
      await fs.writeFile(path.join(directory, 'bin/node'), 'verified node')
      await fs.writeFile(path.join(directory, 'LICENSE'), 'verified license')
    }

    try {
      const result = await pinnedNode('linux-x64', {
        cacheRoot: root,
        download: async url =>
          url.endsWith('SHASUMS256.txt')
            ? Buffer.from(`${archiveHash}  ${archiveName}\n`)
            : archiveBytes,
        cachedDownload: fetchCachedBytes,
        extract: async ({ owned }) => await populateVerifiedTree(owned),
        rename: async (from, to) => {
          await populateVerifiedTree(to)
          throw Object.assign(new Error('another build promoted first'), {
            code: 'EEXIST',
          })
        },
      })

      expect(result).toEqual({
        executable: path.join(cache, 'bin/node'),
        licenseFile: path.join(cache, 'LICENSE'),
      })
      await expect(fs.readFile(result.executable, 'utf8')).resolves.toBe(
        'verified node',
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it.each([false, true])(
    'uses a private extraction when a concurrent promotion is invalid (empty=%s)',
    async empty => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), 'sea-node-race-bad-'),
      )
      const archiveBytes = Buffer.from('verified pinned Node archive')
      const archiveName = `node-v${NODE_VERSION}-linux-x64.tar.gz`
      const archiveHash = createHash('sha256')
        .update(archiveBytes)
        .digest('hex')
      const cache = path.join(root, NODE_VERSION, 'linux-x64', archiveHash)

      try {
        const result = await pinnedNode('linux-x64', {
          cacheRoot: root,
          download: async url =>
            url.endsWith('SHASUMS256.txt')
              ? Buffer.from(`${archiveHash}  ${archiveName}\n`)
              : archiveBytes,
          cachedDownload: fetchCachedBytes,
          extract: async ({ owned }) => {
            await fs.mkdir(path.join(owned, 'bin'), { recursive: true })
            await fs.writeFile(path.join(owned, 'bin/node'), 'verified node')
            await fs.writeFile(path.join(owned, 'LICENSE'), 'verified license')
          },
          rename: async (_from, to) => {
            await fs.mkdir(to, { recursive: true })
            if (!empty) {
              await fs.writeFile(path.join(to, 'unrelated'), 'invalid winner')
            }
            throw Object.assign(new Error('another build promoted first'), {
              code: 'ENOTEMPTY',
            })
          },
        })

        expect(result.temporaryDirectory).toBeDefined()
        await expect(fs.readFile(result.executable, 'utf8')).resolves.toBe(
          'verified node',
        )
        if (empty) {
          await expect(fs.readdir(cache)).resolves.toEqual([])
        } else {
          await expect(
            fs.readFile(path.join(cache, 'unrelated'), 'utf8'),
          ).resolves.toBe('invalid winner')
        }
        await fs.rm(result.temporaryDirectory!, {
          recursive: true,
          force: true,
        })
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    },
  )
})

describe('cdxgen API payload staging', () => {
  it.each([
    ['package.json', 'is not installed'],
    ['LICENSE', 'license file is missing'],
    ['data', 'data directory is missing'],
  ])(
    'rejects an incomplete cdxgen installation missing %s',
    async (missing, message) => {
      const fixture = await createCdxgenFixture()
      try {
        await fs.rm(path.join(fixture.packageRoot, missing), {
          recursive: true,
        })
        await expect(
          stageCdxgenApi(fixture.stageRoot, '11.0.0', {
            ...fixture,
            runRollup: ({ payloadRoot }) =>
              writeRollupPayload(payloadRoot, {
                notices: JSON.stringify({ packages: [], obligations: [] }),
                sources: JSON.stringify({
                  verification: 'unverified',
                  modules: [],
                }),
              }),
          }),
        ).rejects.toThrow(message)
      } finally {
        await fs.rm(fixture.root, { recursive: true, force: true })
      }
    },
  )

  it('stages runtime data without READMEs and records provenance metadata', async () => {
    const fixture = await createCdxgenFixture()
    const result = await stageCdxgenApi(fixture.stageRoot, '11.0.0', {
      ...fixture,
      runRollup: async ({ payloadRoot }) => {
        await fs.mkdir(path.join(payloadRoot, 'lib/cli'), { recursive: true })
        await fs.writeFile(path.join(payloadRoot, 'lib/cli/index.js'), 'worker')
        await fs.writeFile(
          path.join(payloadRoot, 'THIRD-PARTY-NOTICES.json'),
          JSON.stringify({
            packages: [
              {
                licenseFiles: [{ path: 'LICENSE.txt', sha256: 'a'.repeat(64) }],
                noticeFiles: [{ path: 'NOTICE.txt', sha256: 'b'.repeat(64) }],
              },
            ],
            obligations: ['review'],
          }),
        )
        await fs.writeFile(
          path.join(payloadRoot, 'ROLLUP-SOURCE-INVENTORY.json'),
          JSON.stringify({ verification: 'unverified', modules: ['module-a'] }),
        )
      },
    })

    expect(result).toMatchObject({
      packageName: '@cyclonedx/cdxgen',
      version: '11.0.0',
      declaredLockIntegrity: 'sha512-abc',
      license: 'Apache-2.0',
      sourceModuleCount: 1,
      noticePackageCount: 1,
      licenseTextCount: 1,
      noticeTextCount: 1,
      obligationCount: 1,
      noticeDocuments: [
        { path: 'LICENSE.txt', sha256: 'a'.repeat(64) },
        { path: 'NOTICE.txt', sha256: 'b'.repeat(64) },
      ],
    })
    await expect(
      fs.readFile(
        path.join(fixture.stageRoot, 'tools/cdxgen/data/ecosystems.json'),
        'utf8',
      ),
    ).resolves.toBe('{}')
    await expect(
      fs.readdir(path.join(fixture.stageRoot, 'tools/cdxgen/data/templates')),
    ).resolves.toEqual(['sbom.json'])
    await expect(
      fs.readFile(
        path.join(
          fixture.stageRoot,
          'tools/cdxgen/plugins-empty/.socket-empty',
        ),
      ),
    ).resolves.toEqual(Buffer.alloc(0))
    await fs.rm(fixture.root, { recursive: true, force: true })
  })

  it('bundles the cdxgen API and records its source inventory with Rollup', async () => {
    const fixture = await createCdxgenFixture()
    try {
      const entryDir = path.join(fixture.packageRoot, 'lib/cli')
      await fs.mkdir(entryDir, { recursive: true })
      await fs.writeFile(
        path.join(entryDir, 'index.js'),
        'export const createBom = () => ({ bomFormat: "CycloneDX" })',
      )
      const result = await stageCdxgenApi(fixture.stageRoot, '11.0.0', fixture)

      expect(result.sourceModuleCount).toBeGreaterThan(0)
      await expect(
        fs.readFile(
          path.join(fixture.stageRoot, 'tools/cdxgen/lib/cli/index.js'),
          'utf8',
        ),
      ).resolves.toContain('CycloneDX')
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true })
    }
  }, 30_000)

  it('requires package metadata to declare the cdxgen license', async () => {
    const fixture = await createCdxgenFixture()
    try {
      await fs.writeFile(
        path.join(fixture.packageRoot, 'package.json'),
        JSON.stringify({
          name: '@cyclonedx/cdxgen',
          version: '11.0.0',
        }),
      )
      await expect(
        stageCdxgenApi(fixture.stageRoot, '11.0.0', fixture),
      ).rejects.toThrow('does not declare a license')
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true })
    }
  })

  it('rejects an installed package whose metadata does not match the pin', async () => {
    const fixture = await createCdxgenFixture()
    await fs.writeFile(
      path.join(fixture.packageRoot, 'package.json'),
      JSON.stringify({
        name: '@cyclonedx/cdxgen',
        version: '10.0.0',
        license: 'MIT',
      }),
    )
    await expect(
      stageCdxgenApi(fixture.stageRoot, '11.0.0', fixture),
    ).rejects.toThrow('Installed cdxgen package metadata does not match')
    await fs.rm(fixture.root, { recursive: true, force: true })
  })

  it('rejects missing lock integrity and empty Rollup entrypoints', async () => {
    const fixture = await createCdxgenFixture()
    await fs.writeFile(
      path.join(fixture.repositoryRoot, 'pnpm-lock.yaml'),
      'packages: {}\n',
    )
    await expect(
      stageCdxgenApi(fixture.stageRoot, '11.0.0', fixture),
    ).rejects.toThrow('pnpm-lock.yaml has no integrity')
    await fs.writeFile(
      path.join(fixture.repositoryRoot, 'pnpm-lock.yaml'),
      'packages:\n  "@cyclonedx/cdxgen@11.0.0":\n    resolution:\n      integrity: sha512-abc\n',
    )
    await expect(
      stageCdxgenApi(fixture.stageRoot, '11.0.0', {
        ...fixture,
        runRollup: async ({ payloadRoot }) => {
          await fs.mkdir(path.join(payloadRoot, 'lib/cli'), { recursive: true })
          await fs.writeFile(path.join(payloadRoot, 'lib/cli/index.js'), '')
        },
      }),
    ).rejects.toThrow(
      'Rollup did not produce the embedded cdxgen API entrypoint',
    )
    await fs.rm(fixture.root, { recursive: true, force: true })
  })

  it('rejects missing and malformed Rollup notice and source inventories', async () => {
    const fixture = await createCdxgenFixture()
    try {
      await expect(
        stageCdxgenApi(fixture.stageRoot, '11.0.0', {
          ...fixture,
          runRollup: ({ payloadRoot }) => writeRollupPayload(payloadRoot, {}),
        }),
      ).rejects.toThrow('third-party notice inventory')

      await expect(
        stageCdxgenApi(fixture.stageRoot, '11.0.0', {
          ...fixture,
          runRollup: ({ payloadRoot }) =>
            writeRollupPayload(payloadRoot, {
              notices: JSON.stringify({ packages: [] }),
            }),
        }),
      ).rejects.toThrow('invalid structure')

      await expect(
        stageCdxgenApi(fixture.stageRoot, '11.0.0', {
          ...fixture,
          runRollup: ({ payloadRoot }) =>
            writeRollupPayload(payloadRoot, { notices: '{' }),
        }),
      ).rejects.toThrow(SyntaxError)

      await expect(
        stageCdxgenApi(fixture.stageRoot, '11.0.0', {
          ...fixture,
          runRollup: ({ payloadRoot }) =>
            writeRollupPayload(payloadRoot, {
              notices: JSON.stringify({ packages: [], obligations: [] }),
            }),
        }),
      ).rejects.toThrow('source hash inventory')

      await expect(
        stageCdxgenApi(fixture.stageRoot, '11.0.0', {
          ...fixture,
          runRollup: ({ payloadRoot }) =>
            writeRollupPayload(payloadRoot, {
              notices: JSON.stringify({ packages: [], obligations: [] }),
              sources: JSON.stringify({
                verification: 'verified',
                modules: [],
              }),
            }),
        }),
      ).rejects.toThrow('invalid or unexpectedly verified structure')
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true })
    }
  })
})

describe('socket-patch payload staging', () => {
  it.each([
    ['sha512-bad', 'invalid sha512 lockfile integrity'],
    [
      sha512Sri(Buffer.from('expected')),
      'failed pnpm lockfile integrity verification',
    ],
  ])(
    'refuses to stage socket-patch from an invalid lock pin or changed archive',
    async (integrity, error) => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), 'sea-patch-integrity-'),
      )
      try {
        await fs.writeFile(
          path.join(root, 'pnpm-lock.yaml'),
          `packages:\n  '@socketsecurity/socket-patch-darwin-arm64@1.2.3':\n    resolution: {integrity: ${integrity}}\n`,
        )
        await expect(
          stageSocketPatch(
            ['darwin', 'arm64', 'darwin-arm64'],
            root,
            '1.2.3',
            'MIT',
            {
              repositoryRoot: root,
              cachedDownload: fetchCachedBytes,
              download: async () => Buffer.from('changed'),
            },
          ),
        ).rejects.toThrow(error)
        expect(await fs.readdir(root)).toEqual(['pnpm-lock.yaml'])
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    },
  )

  it('verifies the locked package and stages its matching Linux binary and license', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-socket-patch-'))
    const repositoryRoot = path.join(root, 'repo')
    const seaDirectory = path.join(root, 'sea')
    const stage = path.join(root, 'stage')
    const version = '1.2.3'
    const packageName = getSocketPatchPackageName('linux', 'x64', {
      libc: 'musl',
    })
    const binary = linuxX64Elf()
    const archive = gzipSync(
      Buffer.concat([
        tarEntry('package/socket-patch', binary),
        tarEntry(
          'package/package.json',
          Buffer.from(
            JSON.stringify({ name: packageName, version, license: 'MIT' }),
          ),
        ),
        Buffer.alloc(1024),
      ]),
    )
    const sri = sha512Sri(archive)
    try {
      await fs.mkdir(repositoryRoot, { recursive: true })
      await fs.mkdir(path.join(seaDirectory, 'licenses'), { recursive: true })
      await fs.mkdir(stage)
      await fs.writeFile(
        path.join(repositoryRoot, 'pnpm-lock.yaml'),
        `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      socket-patch: {specifier: ${version}, version: ${version}}\npackages:\n  '${packageName}@${version}':\n    resolution: {integrity: ${sri}}\n`,
      )
      await fs.writeFile(
        path.join(seaDirectory, 'licenses/socket-patch-MIT.txt'),
        'MIT license text',
      )

      const result = await stageSocketPatch(
        ['linux', 'x64', 'linux-x64'],
        stage,
        version,
        'MIT',
        {
          libc: 'musl',
          repositoryRoot,
          seaDirectory,
          download: async () => archive,
          cachedDownload: fetchCachedBytes,
        },
      )

      expect(result).toMatchObject({
        packageName,
        integrity: sri,
        license: 'MIT',
      })
      const executable = path.join(stage, 'resources/socket-patch')
      await expect(fs.readFile(executable)).resolves.toEqual(binary)
      await expect(
        fs.readFile(
          path.join(stage, 'resources/socket-patch-LICENSE.txt'),
          'utf8',
        ),
      ).resolves.toBe('MIT license text')
      await expect(fs.stat(executable)).resolves.toMatchObject({
        mode: expect.any(Number),
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('skips a target without a lockfile entry and rejects mismatched package licenses', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'sea-socket-patch-invalid-'),
    )
    const repositoryRoot = path.join(root, 'repo')
    const seaDirectory = path.join(root, 'sea')
    const stage = path.join(root, 'stage')
    const version = '1.2.3'
    const packageName = getSocketPatchPackageName('linux', 'x64', {
      libc: 'musl',
    })
    const binary = linuxX64Elf()
    const archive = gzipSync(
      Buffer.concat([
        tarEntry('package/socket-patch', binary),
        tarEntry(
          'package/package.json',
          Buffer.from(
            JSON.stringify({
              name: packageName,
              version,
              license: 'Apache-2.0',
            }),
          ),
        ),
        Buffer.alloc(1024),
      ]),
    )
    const sri = sha512Sri(archive)
    try {
      await fs.mkdir(repositoryRoot, { recursive: true })
      await fs.mkdir(path.join(seaDirectory, 'licenses'), { recursive: true })
      await fs.mkdir(stage)
      const download = async () => archive
      await fs.writeFile(
        path.join(repositoryRoot, 'pnpm-lock.yaml'),
        'packages: {}\n',
      )
      await expect(
        stageSocketPatch(['linux', 'x64', 'linux-x64'], stage, version, 'MIT', {
          libc: 'musl',
          repositoryRoot,
          seaDirectory,
          download,
          cachedDownload: fetchCachedBytes,
        }),
      ).resolves.toBeUndefined()
      await fs.writeFile(
        path.join(repositoryRoot, 'pnpm-lock.yaml'),
        `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      socket-patch: {specifier: ${version}, version: ${version}}\npackages:\n  '${packageName}@${version}':\n    resolution: {integrity: ${sri}}\n`,
      )
      await expect(
        stageSocketPatch(['linux', 'x64', 'linux-x64'], stage, version, 'MIT', {
          libc: 'musl',
          repositoryRoot,
          seaDirectory,
          download,
          cachedDownload: fetchCachedBytes,
        }),
      ).rejects.toThrow(
        'license Apache-2.0 does not match parent package license MIT',
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it.each([
    [
      'package metadata names another package',
      { name: '@socketsecurity/other', version: '1.2.3', license: 'MIT' },
      linuxX64Elf(),
      'package metadata mismatch',
    ],
    [
      'package metadata has another version',
      {
        name: '@socketsecurity/socket-patch-linux-x64-musl',
        version: '9.9.9',
        license: 'MIT',
      },
      linuxX64Elf(),
      'package metadata mismatch',
    ],
    [
      'package metadata omits its license',
      {
        name: '@socketsecurity/socket-patch-linux-x64-musl',
        version: '1.2.3',
      },
      linuxX64Elf(),
      'does not declare a license',
    ],
    [
      'binary bytes do not match the target platform',
      {
        name: '@socketsecurity/socket-patch-linux-x64-musl',
        version: '1.2.3',
        license: 'MIT',
      },
      Buffer.alloc(64),
      'does not match target linux-x64',
    ],
  ] as const)(
    'rejects socket-patch when %s',
    async (_scenario, metadata, binary, message) => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), 'sea-socket-patch-metadata-'),
      )
      const repositoryRoot = path.join(root, 'repo')
      const stage = path.join(root, 'stage')
      const version = '1.2.3'
      const packageName = getSocketPatchPackageName('linux', 'x64', {
        libc: 'musl',
      })
      const archive = gzipSync(
        Buffer.concat([
          tarEntry('package/socket-patch', binary),
          tarEntry(
            'package/package.json',
            Buffer.from(JSON.stringify(metadata)),
          ),
          Buffer.alloc(1024),
        ]),
      )
      const sri = sha512Sri(archive)
      try {
        await fs.mkdir(repositoryRoot, { recursive: true })
        await fs.mkdir(stage)
        await fs.writeFile(
          path.join(repositoryRoot, 'pnpm-lock.yaml'),
          `lockfileVersion: '9.0'\npackages:\n  '${packageName}@${version}':\n    resolution: {integrity: ${sri}}\n`,
        )

        await expect(
          stageSocketPatch(
            ['linux', 'x64', 'linux-x64'],
            stage,
            version,
            'MIT',
            {
              libc: 'musl',
              repositoryRoot,
              download: async () => archive,
              cachedDownload: fetchCachedBytes,
            },
          ),
        ).rejects.toThrow(message)
        await expect(
          fs.readdir(path.join(stage, 'resources')),
        ).rejects.toMatchObject({ code: 'ENOENT' })
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    },
  )
})

async function fakeSfw(
  _stage: string,
  _platform: string,
  _arch: string,
  id: 'sfw' | 'sfw-free',
) {
  return {
    id,
    version: '1',
    binary: `tools/${id}/${id}`,
    sha256: 'a'.repeat(64),
    source: 'fixture',
    size: 1,
  }
}

it('reports a failed build through the SEA script entry point', async () => {
  const script = fileURLToPath(
    new URL('../../../../src/sea/build-sea.mts', import.meta.url),
  )
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const invocation = Object.create(process, {
    argv: { value: [process.execPath, script, '--not-a-build-option'] },
    exitCode: { value: undefined, writable: true },
  })
  vi.stubGlobal('process', invocation)
  vi.resetModules()
  try {
    await import('../../../../src/sea/build-sea.mts')
    await vi.waitFor(() => {
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Unknown build option: --not-a-build-option',
        }),
      )
    })
    expect(invocation.exitCode).toBe(1)
  } finally {
    vi.unstubAllGlobals()
    vi.resetModules()
    error.mockRestore()
  }
})
