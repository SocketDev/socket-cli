import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

import { nodeArchivePins } from '../../../scripts/release/update-node-pins.mts'
import {
  getSocketPatchPackageName,
  parseArgs,
  sha512IntegrityHex,
} from '../../../scripts/sea/build.mts'
import { findLockedPackageIntegrity } from '../../../scripts/sea/pnpm-lock.mts'
import {
  NODE_VERSION_END,
  NODE_VERSION_START,
  renderSeaReadme,
  updateSeaReadmeVersion,
} from '../../../scripts/sea/readme-version.mts'
import { createSeaCapabilities } from '../../../src/sea/capabilities.mts'
import { seaArchivePaths } from '../../../src/sea/paths/archive.mts'
import { digestVfs } from '../../../src/sea/vfs-digest.mts'
import { readSeaNodeVersion } from '../../utils/sea.mts'

const execFileAsync = promisify(execFile)
// PowerShell's archive cmdlets can be slow on shared Windows CI runners.
const WINDOWS_ARCHIVE_TEST_TIMEOUT_MS = 90_000
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)

describe('SEA build arguments', () => {
  it('allows the output directory to be set through the environment', () => {
    expect(
      parseArgs([], { SOCKET_CLI_SEA_OUTPUT_DIR: '/tmp/sea-artifacts' })
        .outputDir,
    ).toBe(path.resolve('/tmp/sea-artifacts'))
  })

  it('lets an explicit output-dir argument override the environment', () => {
    expect(
      parseArgs(['--output-dir=/tmp/sea-cli'], {
        SOCKET_CLI_SEA_OUTPUT_DIR: '/tmp/sea-env',
      }).outputDir,
    ).toBe(path.resolve('/tmp/sea-cli'))
  })
})

describe('SEA lockfile metadata', () => {
  it('pins the Node archives for every native release target', async () => {
    const version = await readSeaNodeVersion()
    const { node } = JSON.parse(
      await readFile(path.join(root, '.config/release-tools.json'), 'utf8'),
    ) as { node: Record<string, string> }
    const sums = Object.entries(node)
      .map(([name, hash]) => `${hash}  ${name}`)
      .join('\n')
    expect(nodeArchivePins(version, sums)).toEqual(node)
    for (const archive of [
      `node-v${version}-linux-x64-musl.tar.gz`,
      `node-v${version}.tar.xz`,
    ]) {
      const line = `${node[archive]}  ${archive}`
      expect(() => nodeArchivePins(version, sums.replace(line, ''))).toThrow(
        archive,
      )
      expect(() => nodeArchivePins(version, `${sums}\n${line}`)).toThrow(
        archive,
      )
    }
  })

  it('converts only canonical sha512 SRI values to cache-key hex', () => {
    const digest = Buffer.alloc(64, 0x42)
    const integrity = `sha512-${digest.toString('base64')}`
    expect(sha512IntegrityHex(integrity)).toBe(digest.toString('hex'))
    expect(sha512IntegrityHex('sha256-deadbeef')).toBeUndefined()
    expect(sha512IntegrityHex('sha512-bad===')).toBeUndefined()
  })

  it('finds the pinned Windows socket-patch integrity in LF and CRLF lockfiles', async () => {
    const lock = (
      await readFile(path.join(root, 'pnpm-lock.yaml'), 'utf8')
    ).replace(/\r\n/g, '\n')
    const packageName = '@socketsecurity/socket-patch-win32-x64'
    const packageJson = JSON.parse(
      await readFile(path.join(root, 'package.json'), 'utf8'),
    ) as {
      dependencies: { '@socketsecurity/socket-patch': string }
    }
    const version = packageJson.dependencies['@socketsecurity/socket-patch']
    const integrity = findLockedPackageIntegrity(lock, packageName, version)

    expect(integrity).toMatch(/^sha512-/)
    expect(
      findLockedPackageIntegrity(
        lock.replace(/\r?\n/g, '\r\n'),
        packageName,
        version,
      ),
    ).toBe(integrity)
    expect(findLockedPackageIntegrity(lock, packageName, '99.99.99')).toBe(
      undefined,
    )
  })

  it('finds the pinned Linux socket-patch integrity for each libc', async () => {
    const lock = await readFile(path.join(root, 'pnpm-lock.yaml'), 'utf8')
    const packageJson = JSON.parse(
      await readFile(path.join(root, 'package.json'), 'utf8'),
    ) as {
      dependencies: { '@socketsecurity/socket-patch': string }
    }
    const version = packageJson.dependencies['@socketsecurity/socket-patch']
    for (const libc of ['glibc', 'musl'] as const) {
      const packageName = getSocketPatchPackageName('linux', 'x64', { libc })
      expect(findLockedPackageIntegrity(lock, packageName, version)).toMatch(
        /^sha512-/,
      )
    }
    expect(getSocketPatchPackageName('linux', 'x64')).toBe(
      '@socketsecurity/socket-patch-linux-x64-gnu',
    )
  })
})

describe('SEA README Node version', () => {
  it.each([
    NODE_VERSION_START,
    NODE_VERSION_END + NODE_VERSION_START,
    NODE_VERSION_START + NODE_VERSION_START + NODE_VERSION_END,
    NODE_VERSION_START + NODE_VERSION_END + NODE_VERSION_END,
  ])('rejects incomplete, reversed or duplicate README markers', source => {
    expect(() => renderSeaReadme(source, '22.0.0')).toThrow(
      'one ordered Node version marker pair',
    )
  })

  it('renders the pinned version between its hidden markers', async () => {
    const nodeVersion = await readSeaNodeVersion()
    const source = `The builder uses ${NODE_VERSION_START}old${NODE_VERSION_END}.`

    expect(renderSeaReadme(source, nodeVersion)).toBe(
      `The builder uses ${NODE_VERSION_START}\`v${nodeVersion}\`${NODE_VERSION_END}.`,
    )
  })

  it('keeps the checked-in README version in sync with the pin', async () => {
    const readme = await readFile(path.join(root, 'src/sea/README.md'), 'utf8')

    expect(renderSeaReadme(readme, await readSeaNodeVersion())).toBe(readme)
  })

  it('updates only the marked version and is idempotent', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'sea-readme-test-'))
    const readmePath = path.join(directory, 'README.md')
    const source = `Keep this. ${NODE_VERSION_START}old${NODE_VERSION_END} Keep this too.`

    try {
      await writeFile(readmePath, source)

      expect(
        await updateSeaReadmeVersion(readmePath, await readSeaNodeVersion()),
      ).toBe(true)
      expect(await readFile(readmePath, 'utf8')).toBe(
        renderSeaReadme(source, await readSeaNodeVersion()),
      )
      expect(
        await updateSeaReadmeVersion(readmePath, await readSeaNodeVersion()),
      ).toBe(false)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})

describe('SEA capability policy', () => {
  it.each([false, true])(
    'advertises the available SBOM modes with Synp present: %s',
    hasSynp => {
      const capabilities = createSeaCapabilities({
        triple: 'linux-x64',
        hasCdxgen: true,
        hasSynp,
        hasSocketPatch: false,
        hasUv: true,
      })
      expect(capabilities.available).toContain('manifest-cdxgen-npm-lock-v3')
      expect(
        capabilities.available.includes('manifest-cdxgen-yarn-classic'),
      ).toBe(hasSynp)
      expect(capabilities.available.includes('synp')).toBe(hasSynp)
    },
  )

  it('advertises on-demand Coana with the core build capabilities', () => {
    expect(
      createSeaCapabilities({
        triple: 'linux-x64',
        hasCdxgen: false,
        hasSynp: false,
        hasSocketPatch: false,
        hasUv: false,
      }).available,
    ).toEqual(['socket-core', 'sfw', 'sfw-free', 'coana'])
  })
})

describe('SEA archive paths', () => {
  it('archives staged native tools through their shared tools parent', () => {
    const paths = seaArchivePaths(['package.json'])
    expect(paths.filter(item => item === 'tools')).toHaveLength(1)
    expect(paths).not.toContain('external')
    expect(paths).not.toContain('tools/cdxgen')
    expect(paths).not.toContain('tools/synp')
    expect(paths).not.toContain('tools/uv')
  })

  it.skipIf(process.platform !== 'win32')(
    'keeps nested tools paths in a real Windows ZIP round trip',
    async () => {
      const directory = await mkdtemp(path.join(os.tmpdir(), 'sea-zip-test-'))
      const stage = path.join(directory, 'stage')
      const archive = path.join(directory, 'tools.zip')
      const expanded = path.join(directory, 'expanded')
      const script = path.join(directory, 'archive-fixture.ps1')
      await mkdir(path.join(stage, 'tools/uv'), { recursive: true })
      await writeFile(path.join(stage, 'tools/uv/uv.exe'), 'fixture executable')
      await writeFile(
        script,
        [
          'param([string]$Stage, [string]$Archive, [string]$Expanded)',
          "$ErrorActionPreference = 'Stop'",
          "Compress-Archive -LiteralPath (Join-Path $Stage 'tools') -DestinationPath $Archive -Force",
          'Add-Type -AssemblyName System.IO.Compression.FileSystem',
          '[System.IO.Compression.ZipFile]::ExtractToDirectory($Archive, $Expanded)',
          "if (-not (Test-Path (Join-Path $Expanded 'tools/uv/uv.exe'))) { throw 'Nested uv executable was flattened' }",
        ].join('\n'),
      )
      try {
        await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            script,
            stage,
            archive,
            expanded,
          ],
          { timeout: WINDOWS_ARCHIVE_TEST_TIMEOUT_MS },
        )
        expect(
          (await stat(path.join(expanded, 'tools/uv/uv.exe'))).isFile(),
        ).toBe(true)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    },
    WINDOWS_ARCHIVE_TEST_TIMEOUT_MS,
  )
})

describe('SEA bootstrap Rolldown config', () => {
  it('smoke tests the packaged bootstrap and detects a changed payload', async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), 'sea-bootstrap-test-'),
    )
    const output = path.join(directory, 'bootstrap.cjs')
    try {
      const resources = path.join(directory, 'resources')
      await mkdir(resources)
      const payload = path.join(resources, 'payload')
      await writeFile(payload, 'build')
      await mkdir(path.join(directory, 'dist'))
      const entries = ['resources', 'dist']
      await execFileAsync(
        process.execPath,
        [
          path.join(root, 'node_modules/rolldown/bin/cli.mjs'),
          '--configLoader',
          'native',
          '-c',
          path.join(root, '.config/rolldown.sea.config.mjs'),
          '--file',
          output,
        ],
        {
          env: {
            ...process.env,
            SEA_SMOKE_TEST: JSON.stringify({
              digest: digestVfs(directory, entries),
            }),
          },
          timeout: 30_000,
        },
      )
      const run = () =>
        execFileAsync(process.execPath, [output, 'sea', 'smoke-test'])
      expect((await run()).stdout).toContain('VFS smoke test passed')
      await writeFile(payload, 'other')
      await expect(run()).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining('Embedded VFS differs'),
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 30_000)
})
