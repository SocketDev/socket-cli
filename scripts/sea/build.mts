#!/usr/bin/env node
/* eslint-disable no-await-in-loop -- Target builds mutate shared staging and output paths. */
/** Build a self-contained root Socket CLI using the pinned Node 27 SEA/VFS APIs. */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { fingerprintSeaBuildInputs } from './build/input-fingerprint.mts'
import { acquireBuildLock } from './build/lock.mts'
import { publishArtifactPair } from './build/publish.mts'
import { smokeTestSea } from './build/smoke-test.mts'
import { downloadBytes } from './download-bytes.mts'
import { findLockedPackageIntegrity } from './pnpm-lock.mts'
import { updateSeaReadmeVersion } from './readme-version.mts'
import { validateNativeBinary } from './stage/native-binary.mts'
import { SIGNED_OPENTUI_PATH } from './stage/opentui.mts'
import { stageOverrides } from './stage/overrides.mts'
import { stageSfw } from './stage/sfw.mts'
import { stageSynp } from './stage/synp.mts'
import { stageUv } from './stage/uv.mts'
import {
  assertPackageContents,
  isReadme,
} from '../../src/paths/package-contents.mts'
import { createSeaCapabilities } from '../../src/sea/capabilities.mts'
import { cachedDownload } from '../../src/sea/download-cache.mts'
import { NODE_VERSION } from '../../src/sea/node-version.mts'
import {
  SEA_CAPABILITIES_PATH,
  SEA_RESOURCES_DIRECTORY,
  seaArchivePaths,
} from '../../src/sea/paths/archive.mts'
import {
  SEA_NODE_LICENSE_PATH,
  SEA_SOCKET_PATCH_LICENSE_PATH,
  detectLinuxLibc,
  nativeTarget,
  seaNativeToolPaths,
} from '../../src/sea/paths/native-tools.mts'
import { SEA_VERSION } from '../../src/sea/version.mts'
import { digestVfs } from '../../src/sea/vfs-digest.mts'
import { errorMessage } from '../../src/utils/errors.mts'
import { quotePowerShell } from '../../src/utils/quote-powershell.mts'
import { verifyAppleLibrarySignature } from '../lib/apple-signing.mts'
import { digestFile } from '../lib/digest-file.mts'
import { checkHelpRows } from '../lib/help-rows.mts'

const SEA_DIRECTORY = fileURLToPath(new URL('../../src/sea', import.meta.url))
const REPOSITORY_ROOT = path.resolve(SEA_DIRECTORY, '../..')
const MAX_PINNED_ARCHIVE_BYTES = 512 * 1024 * 1024
// `pnpm build:dist:src` starts by deleting `dist/`. Keep SEA artifacts outside
// that managed distribution tree so an ordinary package build cannot erase
// the output of a preceding SEA build.
const DEFAULT_OUT = path.join(REPOSITORY_ROOT, 'build/sea')

const TARGETS = [
  ['darwin', 'arm64', 'darwin-arm64'],
  ['linux', 'arm64', 'linux-arm64'],
  ['linux', 'x64', 'linux-x64'],
  ['linux', 'x64', 'linux-x64-musl'],
  ['win32', 'arm64', 'win-arm64'],
  ['win32', 'x64', 'win-x64'],
] as const

export function getSocketPatchPackageName(
  platform: string,
  arch: string,
  options?: { libc?: 'glibc' | 'musl' | undefined } | undefined,
): string {
  if (platform === 'linux') {
    const libc = options?.libc
    const packageLibc = libc === 'musl' ? 'musl' : 'gnu'
    return `@socketsecurity/socket-patch-linux-${arch}-${packageLibc}`
  }
  const packagePlatform = platform === 'win32' ? 'win32' : platform
  return `@socketsecurity/socket-patch-${packagePlatform}-${arch}`
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

/** @internal Exposed for focused Node payload staging tests. */
export async function stageNodeRuntime(
  stage: string,
  platform: string,
  executable: string,
) {
  const paths = seaNativeToolPaths('node', platform)
  const binary = path.join(stage, paths.binary)
  await fs.mkdir(path.dirname(binary), { recursive: true })
  await fs.copyFile(executable, binary)
  const sha256 = await digestFile(binary)
  const { size } = await fs.stat(binary)
  await fs.writeFile(path.join(stage, paths.digest), `${sha256}\n`)
  return { file: paths.binary, sha256, size }
}

/** @internal Exposed for focused deterministic payload hashing tests. */
export async function digestTree(directory: string): Promise<string> {
  const entries: Array<{
    path: string
    type: 'file' | 'symlink'
    mode: number
    sha256?: string
    target?: string
  }> = []
  const visit = async (current: string): Promise<void> => {
    const names = (await fs.readdir(current)).sort()
    for (const name of names) {
      const fullPath = path.join(current, name)
      const relativePath = path
        .relative(directory, fullPath)
        .split(path.sep)
        .join('/')
      const stat = await fs.lstat(fullPath)
      if (stat.isDirectory()) {
        await visit(fullPath)
      } else if (stat.isFile()) {
        entries.push({
          path: relativePath,
          type: 'file',
          mode: stat.mode & 0o7777,
          sha256: await digestFile(fullPath),
        })
      } else if (stat.isSymbolicLink()) {
        entries.push({
          path: relativePath,
          type: 'symlink',
          mode: stat.mode & 0o7777,
          target: await fs.readlink(fullPath),
        })
      } else {
        throw new Error(`Unsupported non-file SEA payload entry: ${fullPath}`)
      }
    }
  }
  await visit(directory)
  if (entries.length === 0) {
    throw new Error(`Required SEA payload directory is empty: ${directory}`)
  }
  return sha256(Buffer.from(JSON.stringify(entries)))
}

/** @internal Exposed for focused notice inventory tests. */
export async function listThirdPartyArtifacts(
  directory: string,
  vfsPrefix: string,
): Promise<{
  inventories: Array<{ path: string; sha256: string }>
  documents: Array<{ path: string; sha256: string }>
}> {
  const inventories: Array<{ path: string; sha256: string }> = []
  const documents: Array<{ path: string; sha256: string }> = []
  const visit = async (current: string): Promise<void> => {
    for (const name of (await fs.readdir(current)).sort()) {
      const fullPath = path.join(current, name)
      const stat = await fs.lstat(fullPath)
      if (stat.isDirectory()) {
        await visit(fullPath)
      } else if (stat.isFile()) {
        const relative = path
          .relative(directory, fullPath)
          .split(path.sep)
          .join('/')
        const inventory =
          /^THIRD-PARTY-NOTICES(?:-[A-Za-z0-9._-]+)?\.json$/.test(name)
        if (inventory || relative.includes('third-party-notices/')) {
          const entries = inventory ? inventories : documents
          entries.push({
            path: `${vfsPrefix}/${relative}`,
            sha256: await digestFile(fullPath),
          })
        }
      }
    }
  }
  await visit(directory)
  inventories.sort((left, right) => left.path.localeCompare(right.path))
  documents.sort((left, right) => left.path.localeCompare(right.path))
  return { inventories, documents }
}

/** @internal Exposed for reproducible payload timestamp tests. */
export async function normalizeTreeTimestamps(
  directory: string,
): Promise<void> {
  const fixedTimestamp = Date.UTC(1980, 0, 1) / 1000
  const visit = async (current: string): Promise<void> => {
    const names = (await fs.readdir(current)).sort()
    for (const name of names) {
      const fullPath = path.join(current, name)
      const stat = await fs.lstat(fullPath)
      if (stat.isDirectory()) {
        await visit(fullPath)
      } else if (!stat.isFile()) {
        throw new Error(`Unsupported cdxgen payload entry: ${fullPath}`)
      }
      await fs.utimes(fullPath, fixedTimestamp, fixedTimestamp)
    }
    await fs.utimes(current, fixedTimestamp, fixedTimestamp)
  }
  await visit(directory)
}

export function sha512IntegrityHex(integrity: string): string | undefined {
  const [algorithm, encoded, extra] = integrity.split('-')
  if (algorithm !== 'sha512' || !encoded || extra !== undefined) {
    return undefined
  }
  const digest = Buffer.from(encoded, 'base64')
  if (digest.length !== 64 || digest.toString('base64') !== encoded) {
    return undefined
  }
  return digest.toString('hex')
}

export { findLockedPackageIntegrity } from './pnpm-lock.mts'

/** @internal Exposed for focused socket-patch archive validation tests. */
export function readTarEntries(
  archive: Buffer,
  binaryEntry: string,
): Map<string, Buffer> {
  const tar = gunzipSync(archive)
  const files = new Map<string, Buffer>()
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) {
      break
    }
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const prefix = header
      .subarray(345, 500)
      .toString('utf8')
      .replace(/\0.*$/, '')
    const entryName = prefix ? `${prefix}/${name}` : name
    const type = header[156]
    if (type !== 0 && type !== 48) {
      throw new Error(`Unsupported socket-patch tar entry type at ${entryName}`)
    }
    const sizeText = header
      .subarray(124, 136)
      .toString('ascii')
      .replace(/\0.*$/, '')
      .trim()
    if (!/^[0-7]+$/.test(sizeText)) {
      throw new Error(`Malformed socket-patch tar entry size at ${entryName}`)
    }
    const size = Number.parseInt(sizeText, 8)
    const checksumText = header
      .subarray(148, 156)
      .toString('ascii')
      .replace(/\0.*$/, '')
      .trim()
    const expectedChecksum = Number.parseInt(checksumText, 8)
    let checksum = 0
    for (let index = 0; index < 512; index += 1) {
      checksum += index >= 148 && index < 156 ? 32 : header[index]!
    }
    if (!Number.isFinite(expectedChecksum) || checksum !== expectedChecksum) {
      throw new Error(
        `Invalid socket-patch tar header checksum at ${entryName}`,
      )
    }
    const dataStart = offset + 512
    const dataEnd = dataStart + size
    if (dataEnd > tar.length) {
      throw new Error(`Truncated socket-patch tar entry at ${entryName}`)
    }
    if (entryName !== binaryEntry && entryName !== 'package/package.json') {
      throw new Error(`Unexpected socket-patch tar entry: ${entryName}`)
    }
    if (files.has(entryName)) {
      throw new Error(`Duplicate socket-patch tar entry: ${entryName}`)
    }
    files.set(entryName, Buffer.from(tar.subarray(dataStart, dataEnd)))
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  if (!files.has(binaryEntry) || !files.has('package/package.json')) {
    throw new Error(
      'socket-patch package tarball is missing its executable or package metadata',
    )
  }
  return files
}

export async function stageSocketPatch(
  target: readonly [string, string, string],
  stage: string,
  version: string,
  parentLicense: string,
  options: StageSocketPatchOptions = {},
): Promise<
  | { packageName: string; integrity: string; digest: string; license: string }
  | undefined
> {
  const [platform, arch] = target
  const { signal } = options
  const packageName = getSocketPatchPackageName(platform, arch, {
    libc:
      platform === 'linux' ? (options.libc ?? detectLinuxLibc()) : undefined,
  })
  const repositoryRoot = options.repositoryRoot ?? REPOSITORY_ROOT
  const seaDirectory = options.seaDirectory ?? SEA_DIRECTORY
  const lock = await fs.readFile(
    path.join(repositoryRoot, 'pnpm-lock.yaml'),
    'utf8',
  )
  const integrity = findLockedPackageIntegrity(lock, packageName, version)
  if (!integrity) {
    return undefined
  }
  const url = `https://registry.npmjs.org/${packageName}/-/${packageName.slice(packageName.lastIndexOf('/') + 1)}-${version}.tgz`
  const digest = sha512IntegrityHex(integrity)
  if (!digest) {
    throw new Error(
      `${packageName}@${version} has an invalid sha512 lockfile integrity value`,
    )
  }
  const tarball = await (options.cachedDownload ?? cachedDownload)(
    url,
    {
      algorithm: 'sha512',
      digest,
      maxBytes: MAX_PINNED_ARCHIVE_BYTES,
      signal,
    },
    () =>
      (options.download ?? downloadBytes)(url, {
        maxBytes: MAX_PINNED_ARCHIVE_BYTES,
        signal,
      }),
  )
  if (createHash('sha512').update(tarball).digest('hex') !== digest) {
    throw new Error(
      `${packageName}@${version} failed pnpm lockfile integrity verification`,
    )
  }
  const binaryPath = seaNativeToolPaths('socket-patch', platform).binary
  const executableName = path.basename(binaryPath)
  const binaryEntry = `package/${executableName}`
  const entries = readTarEntries(tarball, binaryEntry)
  const metadata = JSON.parse(
    entries.get('package/package.json')!.toString('utf8'),
  ) as { name?: string; version?: string; license?: string }
  if (metadata.name !== packageName || metadata.version !== version) {
    throw new Error(
      `socket-patch package metadata mismatch for ${packageName}@${version}`,
    )
  }
  if (typeof metadata.license !== 'string' || metadata.license.trim() === '') {
    throw new Error(
      `${packageName}@${version} package metadata does not declare a license`,
    )
  }
  if (metadata.license !== parentLicense) {
    throw new Error(
      `${packageName}@${version} license ${metadata.license} does not match parent package license ${parentLicense}`,
    )
  }
  const binary = entries.get(binaryEntry)!
  validateNativeBinary(binary, platform, arch, 'socket-patch')
  const output = path.join(stage, binaryPath)
  await fs.mkdir(path.dirname(output), { recursive: true })
  await fs.writeFile(output, binary, {
    mode: 0o755,
    flag: 'wx',
  })
  await fs.copyFile(
    path.join(seaDirectory, 'licenses/socket-patch-MIT.txt'),
    path.join(stage, SEA_SOCKET_PATCH_LICENSE_PATH),
  )
  return {
    packageName,
    integrity,
    digest: sha256(binary),
    license: metadata.license,
  }
}

type StagedCdxgenApi = {
  packageName: string
  version: string
  declaredLockIntegrity: string
  license: string
  digest: string
  sourceInventorySha256: string
  sourceModuleCount: number
  noticePackageCount: number
  licenseTextCount: number
  noticeTextCount: number
  obligationCount: number
  noticeDocuments: Array<{ path: string; sha256: string }>
}

type StageSocketPatchOptions = {
  signal?: AbortSignal
  repositoryRoot?: string
  seaDirectory?: string
  libc?: 'glibc' | 'musl'
  download?: typeof downloadBytes
  cachedDownload?: typeof cachedDownload
}

type StageCdxgenOptions = {
  packageRoot?: string
  repositoryRoot?: string
  runRolldown?: (args: {
    packageRoot: string
    payloadRoot: string
  }) => Promise<void>
}

export async function stageCdxgenApi(
  stage: string,
  version: string,
  options: StageCdxgenOptions = {},
): Promise<StagedCdxgenApi> {
  const packageName = '@cyclonedx/cdxgen'
  const repositoryRoot = options.repositoryRoot ?? REPOSITORY_ROOT
  const packageRoot =
    options.packageRoot ??
    path.join(repositoryRoot, 'node_modules/@cyclonedx/cdxgen')
  const packagePath = path.join(packageRoot, 'package.json')
  if (!existsSync(packagePath)) {
    throw new Error(
      `Pinned ${packageName}@${version} is not installed at ${packagePath}`,
    )
  }
  const metadata = JSON.parse(await fs.readFile(packagePath, 'utf8')) as {
    name?: string
    version?: string
    license?: string
  }
  if (metadata.name !== packageName || metadata.version !== version) {
    throw new Error(
      `Installed cdxgen package metadata does not match ${packageName}@${version}`,
    )
  }
  if (typeof metadata.license !== 'string' || metadata.license.trim() === '') {
    throw new Error(
      `${packageName}@${version} package.json does not declare a license`,
    )
  }

  const lock = await fs.readFile(
    path.join(repositoryRoot, 'pnpm-lock.yaml'),
    'utf8',
  )
  const integrity = findLockedPackageIntegrity(lock, packageName, version)
  if (!integrity) {
    throw new Error(
      `pnpm-lock.yaml has no integrity for ${packageName}@${version}`,
    )
  }

  const payloadRoot = path.join(stage, 'tools/cdxgen')
  await fs.mkdir(payloadRoot, { recursive: true })
  if (options.runRolldown) {
    await options.runRolldown({ packageRoot, payloadRoot })
  } else {
    await run(
      'pnpm',
      [
        'exec',
        'rolldown',
        '--configLoader',
        'native',
        '-c',
        '.config/rolldown.cdxgen-sea.config.mjs',
      ],
      {
        SEA_CDXGEN_INPUT: path.join(packageRoot, 'lib/cli/index.js'),
        SEA_CDXGEN_OUTPUT: payloadRoot,
      },
    )
  }
  const entrypoint = path.join(payloadRoot, 'lib/cli/index.js')
  const entryStat = await fs.stat(entrypoint).catch(() => undefined)
  if (!entryStat?.isFile() || entryStat.size === 0) {
    throw new Error(
      'Rolldown did not produce the embedded cdxgen API entrypoint',
    )
  }
  const noticeInventoryPath = path.join(payloadRoot, 'THIRD-PARTY-NOTICES.json')
  const noticeInventoryStat = await fs
    .stat(noticeInventoryPath)
    .catch(() => undefined)
  if (!noticeInventoryStat?.isFile() || noticeInventoryStat.size === 0) {
    throw new Error(
      'Rolldown did not produce the cdxgen third-party notice inventory',
    )
  }
  const noticeInventory = JSON.parse(
    await fs.readFile(noticeInventoryPath, 'utf8'),
  ) as {
    packages?: Array<{
      licenseFiles?: Array<{ path?: unknown; sha256?: unknown }>
      noticeFiles?: Array<{ path?: unknown; sha256?: unknown }>
    }>
    obligations?: unknown[]
  }
  if (
    !Array.isArray(noticeInventory.packages) ||
    !Array.isArray(noticeInventory.obligations)
  ) {
    throw new Error(
      'The cdxgen third-party notice inventory has an invalid structure',
    )
  }
  const noticeDocuments = noticeInventory.packages
    .flatMap(item => [
      ...(item.licenseFiles ?? []),
      ...(item.noticeFiles ?? []),
    ])
    .filter(
      (item): item is { path: string; sha256: string } =>
        typeof item.path === 'string' && typeof item.sha256 === 'string',
    )
    .map(item => ({ path: item.path, sha256: item.sha256 }))
    .sort((left, right) => left.path.localeCompare(right.path))
  const sourceInventoryPath = path.join(
    payloadRoot,
    'ROLLDOWN-SOURCE-INVENTORY.json',
  )
  const sourceInventoryBytes = await fs
    .readFile(sourceInventoryPath)
    .catch(() => undefined)
  if (!sourceInventoryBytes) {
    throw new Error('Rolldown did not produce the cdxgen source hash inventory')
  }
  const sourceInventory = JSON.parse(sourceInventoryBytes.toString('utf8')) as {
    verification?: string
    modules?: unknown[]
  }
  if (
    sourceInventory.verification !== 'unverified' ||
    !Array.isArray(sourceInventory.modules)
  ) {
    throw new Error(
      'The cdxgen source hash inventory has an invalid or unexpectedly verified structure',
    )
  }

  const dataDirectory = path.join(packageRoot, 'data')
  if (!existsSync(dataDirectory)) {
    throw new Error(
      `Required cdxgen data directory is missing: ${dataDirectory}`,
    )
  }
  await fs.cp(dataDirectory, path.join(payloadRoot, 'data'), {
    filter: filename => !isReadme(path.basename(filename)),
    recursive: true,
  })
  await fs.copyFile(packagePath, path.join(payloadRoot, 'package.json'))
  const licensePath = path.join(packageRoot, 'LICENSE')
  if (!existsSync(licensePath)) {
    throw new Error(`Required cdxgen license file is missing: ${licensePath}`)
  }
  await fs.copyFile(licensePath, path.join(payloadRoot, 'LICENSE'))
  // Keep a concrete VFS path for cdxgen's plugin-directory override. The
  // marker does not install or expose any plugin executable.
  const pluginsDirectory = path.join(payloadRoot, 'plugins-empty')
  await fs.mkdir(pluginsDirectory, { recursive: true })
  await fs.writeFile(path.join(pluginsDirectory, '.socket-empty'), '')

  // ZIP stores file timestamps, so normalize the complete cdxgen closure to
  // keep its archive representation stable across otherwise identical builds.
  await normalizeTreeTimestamps(payloadRoot)
  const digest = await digestTree(payloadRoot)
  return {
    packageName,
    version,
    declaredLockIntegrity: integrity,
    license: metadata.license,
    digest,
    sourceInventorySha256: sha256(sourceInventoryBytes),
    sourceModuleCount: sourceInventory.modules.length,
    noticePackageCount: noticeInventory.packages.length,
    licenseTextCount: noticeInventory.packages.reduce(
      (count, item) => count + (item.licenseFiles?.length ?? 0),
      0,
    ),
    noticeTextCount: noticeInventory.packages.reduce(
      (count, item) => count + (item.noticeFiles?.length ?? 0),
      0,
    ),
    obligationCount: noticeInventory.obligations.length,
    noticeDocuments,
  }
}

type PinnedNodeOptions = {
  archivePins?: Record<string, string>
  signal?: AbortSignal
  cacheRoot?: string
  download?: typeof downloadBytes
  cachedDownload?: typeof cachedDownload
  rename?: typeof fs.rename
  extract?: (args: {
    archive: string
    extracted: string
    owned: string
    platform: string
    arch: string
  }) => Promise<void>
}

async function pinnedNode(
  target: string,
  options: PinnedNodeOptions = {},
): Promise<{
  executable: string
  licenseFile: string
  temporaryDirectory?: string
}> {
  const { signal } = options
  const download = options.download ?? downloadBytes
  const downloadCached = options.cachedDownload ?? cachedDownload
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`
  const platform = target.startsWith('win-') ? 'win' : target.split('-')[0]
  const arch = target.split('-')[1]
  if (!platform || !arch) {
    throw new Error(`Invalid Node runtime target: ${target}`)
  }
  const ext = platform === 'win' ? 'zip' : 'tar.gz'
  const archive = `node-v${NODE_VERSION}-${target}.${ext}`
  const pins =
    options.archivePins ??
    JSON.parse(
      await fs.readFile(
        path.join(REPOSITORY_ROOT, '.config/release-tools.json'),
        'utf8',
      ),
    ).node
  const expected = pins?.[archive]
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error(
      `Missing or invalid SHA-256 pin for ${archive} in .config/release-tools.json`,
    )
  }
  const archiveUrl = `${base}/${archive}`
  const bytes = await downloadCached(
    archiveUrl,
    {
      algorithm: 'sha256',
      digest: expected,
      maxBytes: MAX_PINNED_ARCHIVE_BYTES,
      signal,
    },
    () =>
      download(archiveUrl, {
        maxBytes: MAX_PINNED_ARCHIVE_BYTES,
        signal,
      }),
  )
  signal?.throwIfAborted()
  if (sha256(bytes) !== expected) {
    throw new Error(`SHA-256 mismatch for ${archive}`)
  }

  // The archive hash is part of the cache identity. Builds never mutate or
  // clean a shared extraction tree; each extracts into an owned temp dir and
  // atomically promotes the complete result. A cache that exists but fails
  // full-tree validation is left untouched; this build uses its own verified
  // extraction instead of racing another process to repair shared state.
  const cache = path.join(
    options.cacheRoot ?? os.homedir(),
    ...(options.cacheRoot ? [] : ['.cache/socket-sea/node']),
    NODE_VERSION,
    target,
    expected,
  )
  const executableRelative = platform === 'win' ? 'node.exe' : 'bin/node'
  const executable = path.join(cache, executableRelative)

  const cacheParent = path.dirname(cache)
  await fs.mkdir(cacheParent, { recursive: true })
  const owned = await fs.mkdtemp(
    path.join(cacheParent, `.extract-${process.pid}-`),
  )
  let preserveOwned = false
  try {
    const archivePath = path.join(owned, archive)
    await fs.writeFile(archivePath, bytes)
    const extracted = path.join(owned, 'unpacked')
    await fs.mkdir(extracted)
    if (options.extract) {
      await options.extract({
        archive: archivePath,
        extracted,
        owned,
        platform,
        arch,
      })
    } else if (platform === 'win') {
      const ps = `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory(${quotePowerShell(archivePath)}, ${quotePowerShell(extracted)})`
      await run('powershell', ['-NoProfile', '-Command', ps])
      const extractedRoot = path.join(
        extracted,
        `node-v${NODE_VERSION}-win-${arch}`,
      )
      await fs.copyFile(
        path.join(extractedRoot, 'node.exe'),
        path.join(owned, 'node.exe'),
      )
      await fs.copyFile(
        path.join(extractedRoot, 'LICENSE'),
        path.join(owned, 'LICENSE'),
      )
    } else {
      // Git Bash's GNU tar treats Windows drive-letter paths as remote hosts.
      // Use Windows' bsdtar for archive extraction on Windows runners.
      const tarCommand =
        process.platform === 'win32'
          ? path.join(process.env['SystemRoot']!, 'System32', 'tar.exe')
          : 'tar'
      await run(tarCommand, [
        '-xzf',
        archivePath,
        '-C',
        extracted,
        '--strip-components=1',
      ])
      await fs.copyFile(
        path.join(extracted, 'LICENSE'),
        path.join(owned, 'LICENSE'),
      )
      for (const directory of ['bin', 'include', 'lib']) {
        await fs
          .rename(path.join(extracted, directory), path.join(owned, directory))
          .catch(error => {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
              throw error
            }
          })
      }
    }
    await fs.rm(extracted, { recursive: true, force: true })
    await fs.rm(archivePath, { force: true })
    if (!existsSync(path.join(owned, executableRelative))) {
      throw new Error(
        `Verified Node archive did not contain expected executable: ${path.join(owned, executableRelative)}`,
      )
    }
    const nodeLicense = path.join(owned, 'LICENSE')
    if (!(await fs.stat(nodeLicense).catch(() => undefined))?.isFile()) {
      throw new Error(
        'The verified Node archive did not contain its root LICENSE file',
      )
    }

    // Hash the full extracted runtime group against this freshly downloaded
    // and officially verified archive before reusing any warm cache entry.
    const verifiedTree = await digestTree(owned)
    const cachedStat = await fs.lstat(cache).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined
      }
      throw error
    })
    if (cachedStat) {
      if (
        cachedStat.isDirectory() &&
        !cachedStat.isSymbolicLink() &&
        (await digestTree(cache).catch(() => '')) === verifiedTree
      ) {
        return { executable, licenseFile: path.join(cache, 'LICENSE') }
      }
      preserveOwned = true
      return {
        executable: path.join(owned, executableRelative),
        licenseFile: nodeLicense,
        temporaryDirectory: owned,
      }
    }
    try {
      await (options.rename ?? fs.rename)(owned, cache)
    } catch (error) {
      // A concurrent build may have promoted first. Accept it only if its
      // complete runtime tree matches the verified extraction owned here.
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY') {
        throw error
      }
      const concurrentStat = await fs.lstat(cache).catch(() => undefined)
      if (
        concurrentStat?.isDirectory() &&
        !concurrentStat.isSymbolicLink() &&
        (await digestTree(cache).catch(() => '')) === verifiedTree
      ) {
        return { executable, licenseFile: path.join(cache, 'LICENSE') }
      }
      preserveOwned = true
      return {
        executable: path.join(owned, executableRelative),
        licenseFile: nodeLicense,
        temporaryDirectory: owned,
      }
    }
  } finally {
    if (!preserveOwned) {
      await fs.rm(owned, { recursive: true, force: true })
    }
  }
  if (!existsSync(executable)) {
    throw new Error(
      `Verified Node archive did not produce expected executable: ${executable}`,
    )
  }
  return { executable, licenseFile: path.join(cache, 'LICENSE') }
}

async function run(
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
  cwd = REPOSITORY_ROOT,
): Promise<void> {
  const { default: spawn } = await import('cross-spawn')
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: 'inherit',
      env: { ...process.env, ...env },
    })
    child.once('error', reject)
    child.once('close', code =>
      code === 0
        ? resolve()
        : reject(new Error(`${command} exited with ${code}`)),
    )
  })
}

export function parseArgs(
  argv = process.argv.slice(2),
  env = process.env,
): { outputDir: string } {
  const result = {
    outputDir: env['SOCKET_CLI_SEA_OUTPUT_DIR']
      ? path.resolve(env['SOCKET_CLI_SEA_OUTPUT_DIR'])
      : DEFAULT_OUT,
  }
  for (const arg of argv) {
    if (arg === '--') {
      continue
    }
    const [key, ...rest] = arg.replace(/^--/, '').split('=')
    const value = rest.join('=')
    if (key === 'output-dir' && value) {
      result.outputDir = path.resolve(value)
    } else if (key === 'output-dir') {
      throw new Error('--output-dir requires a directory')
    } else {
      throw new Error(`Unknown build option: ${arg}`)
    }
  }
  return result
}

type MainOptions = {
  argv?: string[]
  env?: NodeJS.ProcessEnv
  hostPlatform?: string
  hostArch?: string
  repositoryRoot?: string
  seaDirectory?: string
  updateReadme?: typeof updateSeaReadmeVersion
  pinnedNode?: typeof pinnedNode
  acquireLock?: typeof acquireBuildLock
  stageCdxgenApi?: typeof stageCdxgenApi
  stageSynp?: typeof stageSynp
  stageOverrides?: typeof stageOverrides
  stageSfw?: typeof stageSfw
  stageUv?: typeof stageUv
  stageSocketPatch?: typeof stageSocketPatch
  stageNodeRuntime?: typeof stageNodeRuntime
  run?: typeof run
  smokeTest?: typeof smokeTestSea
  publish?: typeof publishArtifactPair
  digestVfs?: typeof digestVfs
  archiveOutput?: 'default' | 'win32'
  windowsTarPath?: string
  readmeUpdateAlreadyDone?: boolean
  lockAlreadyAcquired?: boolean
  lockRelease?: () => Promise<void>
}

async function main(mainOptions: MainOptions = {}): Promise<void> {
  const env = mainOptions.env ?? process.env
  const options = parseArgs(mainOptions.argv, env)
  const hostPlatform = mainOptions.hostPlatform ?? process.platform
  const hostArch = mainOptions.hostArch ?? process.arch
  const repositoryRoot = mainOptions.repositoryRoot ?? REPOSITORY_ROOT
  const seaDirectory = mainOptions.seaDirectory ?? SEA_DIRECTORY
  const hostTarget = nativeTarget(hostPlatform, hostArch).replace(
    /^win32-/u,
    'win-',
  )
  const target = TARGETS.find(([, , triple]) => triple === hostTarget)
  if (!target) {
    throw new Error(
      `SEA builds are unavailable on ${hostPlatform}-${hostArch}. Supported hosts: ${TARGETS.map(([, , triple]) => triple).join(', ')}`,
    )
  }
  checkHelpRows()
  if (!mainOptions.readmeUpdateAlreadyDone) {
    await (mainOptions.updateReadme ?? updateSeaReadmeVersion)(
      path.join(seaDirectory, 'README.md'),
      NODE_VERSION,
    )
  }
  const [, , triple] = target
  const packageJson = JSON.parse(
    await fs.readFile(path.join(repositoryRoot, 'package.json'), 'utf8'),
  ) as {
    version?: string
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const socketPatchVersion =
    packageJson.dependencies?.['@socketsecurity/socket-patch']
  if (
    !socketPatchVersion ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
      socketPatchVersion,
    )
  ) {
    throw new Error(
      '@socketsecurity/socket-patch must have an exact semver version in package.json to build the SEA payload',
    )
  }
  const socketPatchPackage = JSON.parse(
    await fs.readFile(
      path.join(
        repositoryRoot,
        'node_modules/@socketsecurity/socket-patch/package.json',
      ),
      'utf8',
    ),
  ) as {
    name?: string
    version?: string
    license?: string
  }
  if (
    socketPatchPackage.name !== '@socketsecurity/socket-patch' ||
    socketPatchPackage.version !== socketPatchVersion
  ) {
    throw new Error(
      `Installed @socketsecurity/socket-patch metadata does not match pinned version ${socketPatchVersion}`,
    )
  }
  const socketPatchLicense = socketPatchPackage.license
  if (
    typeof socketPatchLicense !== 'string' ||
    socketPatchLicense.trim() === ''
  ) {
    throw new Error(
      `Pinned @socketsecurity/socket-patch@${socketPatchVersion} package.json does not declare a license`,
    )
  }
  const out = path.resolve(options.outputDir)
  await fs.mkdir(out, { recursive: true })
  const releaseOutputLock = mainOptions.lockAlreadyAcquired
    ? (mainOptions.lockRelease ?? (async () => {}))
    : await (mainOptions.acquireLock ?? acquireBuildLock)(
        path.join(out, '.socket-sea.lock'),
      )
  let temporaryNodeDirectory: string | undefined
  let stageDirectory: string | undefined
  try {
    const signedOpenTui = env[SIGNED_OPENTUI_PATH]
    if (signedOpenTui && target[0] !== 'darwin') {
      throw new Error('Signed OpenTUI builds require macOS.')
    }
    const buildInputsSha256 = await fingerprintSeaBuildInputs(
      repositoryRoot,
      env,
    )
    const stage = (stageDirectory = await fs.mkdtemp(
      path.join(os.tmpdir(), `socket-sea-${process.pid}-`),
    ))
    const stageDist = path.join(stage, 'dist')
    await fs.mkdir(stageDist, { recursive: true })
    await fs.mkdir(path.join(stage, SEA_RESOURCES_DIRECTORY), {
      recursive: true,
    })

    const cdxgenVersion = packageJson.devDependencies?.['@cyclonedx/cdxgen']
    const synpVersion = packageJson.devDependencies?.['synp']
    const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
    if (!cdxgenVersion || !exactVersion.test(cdxgenVersion)) {
      throw new Error(
        '@cyclonedx/cdxgen must have an exact version in devDependencies to build the SEA payload',
      )
    }
    if (!synpVersion || !exactVersion.test(synpVersion)) {
      throw new Error(
        'synp must have an exact version in devDependencies to build the Yarn Classic SEA payload',
      )
    }
    const controller = new AbortController()
    const { signal } = controller
    const prepErrors: Error[] = []
    async function prepare<T>(
      label: string,
      task: () => T | Promise<T>,
    ): Promise<T> {
      try {
        signal.throwIfAborted()
        return await task()
      } catch (cause) {
        if (!signal.aborted || cause !== signal.reason) {
          const error = new Error(
            `SEA preparation failed: ${label}: ${errorMessage(cause)}`,
            { cause },
          )
          prepErrors.push(error)
          controller.abort(error)
        }
        throw cause
      }
    }
    const prepTasks = [
      prepare('socket-patch payload', () =>
        (mainOptions.stageSocketPatch ?? stageSocketPatch)(
          target,
          stage,
          socketPatchVersion,
          socketPatchLicense,
          { signal },
        ),
      ),
      prepare('cdxgen and synp payloads', async () => {
        const cdxgenApi = await (mainOptions.stageCdxgenApi ?? stageCdxgenApi)(
          stage,
          cdxgenVersion,
        )
        signal.throwIfAborted()
        const synpPayload = await (mainOptions.stageSynp ?? stageSynp)(
          stage,
          synpVersion,
        )
        return { cdxgenApi, synpPayload }
      }),
      prepare('Node runtime', async () => {
        const runtime = await (mainOptions.pinnedNode ?? pinnedNode)(triple, {
          signal,
        })
        temporaryNodeDirectory = runtime.temporaryDirectory
        signal.throwIfAborted()
        const payload = await (
          mainOptions.stageNodeRuntime ?? stageNodeRuntime
        )(stage, target[0], runtime.executable)
        return {
          executable: runtime.executable,
          licenseFile: runtime.licenseFile,
          payload,
        }
      }),
      prepare('uv payload', () =>
        (mainOptions.stageUv ?? stageUv)(stage, target[0], target[1], {
          signal,
        }),
      ),
      prepare('sfw payload', () =>
        (mainOptions.stageSfw ?? stageSfw)(
          stage,
          target[0],
          target[1],
          'sfw',
          signal,
        ),
      ),
      prepare('sfw-free payload', () =>
        (mainOptions.stageSfw ?? stageSfw)(
          stage,
          target[0],
          target[1],
          'sfw-free',
          signal,
        ),
      ),
      // Rolldown writes dist while native payloads are staged.
      prepare('CLI bundle', () =>
        (mainOptions.run ?? run)(
          'pnpm',
          [
            'exec',
            'dotenvx',
            '-q',
            'run',
            '-f',
            '.env.local',
            '--',
            'rolldown',
            '--configLoader',
            'native',
            '-c',
            '.config/rolldown.dist.config.mjs',
          ],
          {
            SOCKET_SEA_BUILD: 'true',
            SOCKET_SEA_DIST_DIR: stageDist,
            [SIGNED_OPENTUI_PATH]: env[SIGNED_OPENTUI_PATH],
            INLINED_SOCKET_CLI_VERSION: SEA_VERSION,
            INLINED_SOCKET_CLI_LEGACY_BUILD: 'false',
            INLINED_SOCKET_CLI_SENTRY_BUILD: 'false',
            INLINED_SOCKET_CLI_PUBLISHED_BUILD: 'true',
          },
        ),
      ),
    ] as const
    const prepResults = await Promise.allSettled(prepTasks)
    if (prepErrors.length > 0) {
      throw new AggregateError(
        prepErrors,
        'One or more independent SEA payload preparation steps failed',
      )
    }
    const socketPatch = (
      prepResults[0] as PromiseFulfilledResult<
        Awaited<ReturnType<typeof stageSocketPatch>>
      >
    ).value
    const { cdxgenApi, synpPayload } = (
      prepResults[1] as PromiseFulfilledResult<{
        cdxgenApi: Awaited<ReturnType<typeof stageCdxgenApi>>
        synpPayload: Awaited<ReturnType<typeof stageSynp>>
      }>
    ).value
    type FirewallResult = PromiseFulfilledResult<
      Awaited<ReturnType<typeof stageSfw>>
    >
    const sfwPayload = (prepResults[4] as FirewallResult).value
    const freePayload = (prepResults[5] as FirewallResult).value
    const uvPayload = (
      prepResults[3] as PromiseFulfilledResult<
        Awaited<ReturnType<typeof stageUv>>
      >
    ).value
    const {
      executable: node,
      licenseFile: nodeLicense,
      payload: nodePayload,
    } = (
      prepResults[2] as PromiseFulfilledResult<{
        executable: string
        licenseFile: string
        payload: Awaited<ReturnType<typeof stageNodeRuntime>>
      }>
    ).value
    let openTuiSignature
    if (signedOpenTui) {
      const { binary } = seaNativeToolPaths('opentui', target[0])
      const stagedLibrary = path.join(stage, binary)
      const sha256 = await digestFile(stagedLibrary)
      if (sha256 !== (await digestFile(signedOpenTui))) {
        throw new Error(
          'The staged OpenTUI library does not match the signed copy.',
        )
      }
      openTuiSignature = {
        id: 'opentui',
        file: binary,
        sha256,
        teamId: verifyAppleLibrarySignature(stagedLibrary),
      }
    }
    const patchPaths = seaNativeToolPaths('socket-patch', target[0])
    if (socketPatch) {
      await fs.writeFile(
        path.join(stage, patchPaths.digest),
        `${socketPatch.digest}\n`,
      )
    }

    const synpLockIntegrity = findLockedPackageIntegrity(
      await fs.readFile(path.join(REPOSITORY_ROOT, 'pnpm-lock.yaml'), 'utf8'),
      synpPayload.packageName,
      synpPayload.version,
    )
    if (!synpLockIntegrity?.startsWith('sha512-')) {
      throw new Error(
        `pnpm-lock.yaml has no integrity for synp@${synpPayload.version}`,
      )
    }
    const { stagedFiles: overrideFiles, ...overrides } = (
      mainOptions.stageOverrides ?? stageOverrides
    )(stage, repositoryRoot)
    const archive = path.join(stage, 'socket-vfs.zip')
    const bootstrap = path.join(stage, 'bootstrap.cjs')
    const seaConfig = path.join(stage, 'sea-config.json')
    const rootFiles = [
      'package.json',
      'requirements.json',
      'translations.json',
      'LICENSE',
      SEA_NODE_LICENSE_PATH,
    ]
    for (const filename of rootFiles) {
      const source =
        filename === SEA_NODE_LICENSE_PATH
          ? nodeLicense
          : path.join(REPOSITORY_ROOT, filename)
      if (!existsSync(source)) {
        throw new Error(`Required SEA VFS runtime file is missing: ${source}`)
      }
      if (filename === 'package.json') {
        const packageJson = JSON.parse(await fs.readFile(source, 'utf8')) as {
          devDependencies?: unknown
          private?: boolean
          version?: string
        }
        delete packageJson.devDependencies
        delete packageJson.private
        packageJson.version = SEA_VERSION
        await fs.writeFile(
          path.join(stage, filename),
          `${JSON.stringify(packageJson, null, 2)}\n`,
        )
      } else {
        await fs.copyFile(source, path.join(stage, filename))
      }
    }
    const cli = await fs
      .stat(path.join(stage, 'dist/cli.js'))
      .catch(() => undefined)
    if (!cli?.isFile() || cli.size === 0) {
      throw new Error(
        'Required SEA payload is missing or malformed: dist/cli.js',
      )
    }
    const capabilities = createSeaCapabilities({
      triple,
      hasCdxgen: true,
      hasSynp: true,
      hasSocketPatch: Boolean(socketPatch),
      hasUv: true,
      socketPatchVersion,
    })
    await fs.writeFile(
      path.join(stage, SEA_CAPABILITIES_PATH),
      `${JSON.stringify(capabilities, null, 2)}\n`,
    )
    // VFS archives and named SEA assets are mutually exclusive in Node 27.
    // Native tools belong in the archive too, then are read from the VFS and
    // materialized only at invocation time.
    const archivePaths = seaArchivePaths(rootFiles)
    const stagedPaths = await fs.readdir(stage, { recursive: true })
    assertPackageContents(
      stagedPaths
        .map(filename => filename.split(path.sep).join('/'))
        // Only the native archive may contain the files we just packed.
        // Keep checking every other path, including stray files in that folder.
        .filter(
          filename =>
            archivePaths.includes(filename.split('/')[0]!) &&
            !overrideFiles.has(filename),
        ),
    )
    if ((mainOptions.archiveOutput ?? process.platform) === 'win32') {
      // Windows PowerShell's Compress-Archive may emit backslashes in ZIP
      // entry names. Node's VFS resolves POSIX paths such as dist/cli.js.
      // Git Bash also ships GNU tar, which cannot write ZIP archives.
      const windowsTar =
        mainOptions.windowsTarPath ??
        path.join(process.env['SystemRoot']!, 'System32', 'tar.exe')
      await (mainOptions.run ?? run)(
        windowsTar,
        ['--format', 'zip', '-cf', archive, ...archivePaths],
        undefined,
        stage,
      )
    } else {
      await (mainOptions.run ?? run)(
        'zip',
        ['-q', '-r', archive, ...archivePaths],
        undefined,
        stage,
      )
    }
    const archiveStat = await fs.stat(archive).catch(() => undefined)
    if (!archiveStat?.isFile() || archiveStat.size === 0) {
      throw new Error('SEA VFS archive was not created or is empty')
    }
    await (mainOptions.run ?? run)(
      'pnpm',
      [
        'exec',
        'rolldown',
        '--configLoader',
        'native',
        '-c',
        '.config/rolldown.sea.config.mjs',
      ],
      {
        SEA_BOOTSTRAP: path.join(SEA_DIRECTORY, 'bootstrap.mts'),
        SEA_OUTPUT: bootstrap,
        SEA_SMOKE_TEST: JSON.stringify({
          digest: (mainOptions.digestVfs ?? digestVfs)(stage, archivePaths),
          nodeVersion: NODE_VERSION,
          sfwVersion: sfwPayload.version,
          uvVersion: uvPayload?.version,
        }),
      },
    )

    // Check the final CLI chunks and bootstrap before sealing the executable.
    await (mainOptions.run ?? run)(process.execPath, [
      'scripts/sea/build/check/codegen.mjs',
      stage,
    ])
    const config = {
      main: bootstrap,
      output: path.join(
        stage,
        triple.startsWith('win-') ? `socket-${triple}.exe` : `socket-${triple}`,
      ),
      disableExperimentalSEAWarning: true,
      useVfs: true,
      vfsArchive: archive,
      execArgv: [
        '--no-global-search-paths',
        '--disable-warning=ExperimentalWarning',
      ],
      execArgvExtension: 'none',
    }
    await fs.writeFile(seaConfig, JSON.stringify(config, null, 2))
    await (mainOptions.run ?? run)(node, ['--build-sea', seaConfig])
    const output = config.output
    if (!triple.startsWith('win-')) {
      await fs.chmod(output, 0o755)
    }
    if (triple.startsWith('darwin-')) {
      await (mainOptions.run ?? run)('codesign', ['--sign', '-', output])
    }

    await (mainOptions.smokeTest ?? smokeTestSea)(
      output,
      path.join(stage, 'smoke-test'),
      SEA_VERSION,
      socketPatchVersion,
      capabilities,
    )
    const appVersion = SEA_VERSION
    const payloads: Array<Record<string, unknown>> = [
      {
        id: 'node-runtime',
        version: NODE_VERSION,
        ...nodePayload,
        license: 'MIT',
        notices: [
          {
            type: 'license',
            value: 'MIT',
            path: SEA_NODE_LICENSE_PATH,
            sha256: await digestFile(path.join(stage, SEA_NODE_LICENSE_PATH)),
          },
        ],
      },
      {
        id: 'socket-vfs',
        version: appVersion,
        file: path.basename(output),
        sha256: await digestFile(output),
      },
      {
        id: 'socket-vfs-archive',
        version: appVersion,
        file: 'embedded-vfs-archive',
        sha256: await digestFile(archive),
      },
      {
        id: 'socket-dist',
        version: appVersion,
        file: 'dist/',
        sha256: await digestTree(path.join(stage, 'dist')),
      },
      ...(await Promise.all(
        rootFiles.map(async filename => ({
          id: `runtime-file:${filename}`,
          version: appVersion,
          file: filename,
          sha256: await digestFile(path.join(stage, filename)),
        })),
      )),
    ]
    if (openTuiSignature) {
      payloads.push(openTuiSignature)
    }
    if (socketPatch) {
      payloads.push({
        id: 'socket-patch',
        version: socketPatchVersion,
        package: socketPatch.packageName,
        integrity: socketPatch.integrity,
        license: socketPatch.license,
        notices: [
          {
            type: 'license',
            value: socketPatch.license,
            path: SEA_SOCKET_PATCH_LICENSE_PATH,
          },
        ],
        file: 'SEA asset: socket-patch',
        source: patchPaths.binary,
        digestFile: patchPaths.digest,
        sha256: socketPatch.digest,
      })
    }
    payloads.push({
      id: 'cdxgen-api',
      version: cdxgenApi.version,
      package: cdxgenApi.packageName,
      declaredLockIntegrity: cdxgenApi.declaredLockIntegrity,
      sourceVerification: 'unverified',
      sourceVerificationReason:
        'The frozen lockfile SRI is recorded as declared metadata. Installed Rolldown module hashes are provided separately and are not authenticated against the locked tarballs or generated bundle bytes.',
      sourceInventory: {
        file: 'tools/cdxgen/ROLLDOWN-SOURCE-INVENTORY.json',
        sha256: cdxgenApi.sourceInventorySha256,
        moduleCount: cdxgenApi.sourceModuleCount,
      },
      license: cdxgenApi.license,
      notices: [
        {
          type: 'license',
          value: cdxgenApi.license,
          path: 'tools/cdxgen/LICENSE',
        },
        {
          type: 'third-party-notice-inventory',
          path: 'tools/cdxgen/THIRD-PARTY-NOTICES.json',
        },
      ],
      thirdPartyNotices: {
        inventory: 'tools/cdxgen/THIRD-PARTY-NOTICES.json',
        documents: cdxgenApi.noticeDocuments,
        packageCount: cdxgenApi.noticePackageCount,
        licenseTextCount: cdxgenApi.licenseTextCount,
        noticeTextCount: cdxgenApi.noticeTextCount,
        flaggedObligationCount: cdxgenApi.obligationCount,
      },
      file: 'tools/cdxgen/',
      entrypoint: 'tools/cdxgen/sea-worker.js',
      sha256: cdxgenApi.digest,
    })
    payloads.push({
      id: 'synp-api',
      version: synpPayload.version,
      package: synpPayload.packageName,
      declaredLockIntegrity: synpLockIntegrity,
      sourceVerification: 'unverified',
      sourceVerificationReason:
        'The frozen lockfile SRI and staged payload digest are recorded. No per-module source inventory is emitted, and neither value authenticates installed or transformed source bytes against the locked tarball.',
      license: synpPayload.license,
      notices: [
        {
          type: 'license',
          value: synpPayload.license,
          path: 'tools/synp/LICENSE',
        },
        {
          type: 'third-party-notice-inventory',
          path: 'tools/synp/THIRD-PARTY-NOTICES.json',
        },
      ],
      thirdPartyNotices: {
        inventory: 'tools/synp/THIRD-PARTY-NOTICES.json',
        inventorySha256: synpPayload.noticeInventorySha256,
        documents: synpPayload.noticeDocuments,
        packageCount: synpPayload.noticePackageCount,
        flaggedObligationCount: synpPayload.obligationCount,
      },
      file: 'tools/synp/',
      entrypoint: 'tools/synp/bin/synp.js',
      sha256: synpPayload.integrity,
    })
    payloads.push(sfwPayload, freePayload, overrides)
    payloads.push({
      id: 'uv',
      package: uvPayload.packageName,
      version: uvPayload.version,
      target: uvPayload.target,
      source: uvPayload.sourceUrl,
      archiveSha256: uvPayload.declaredArchiveSha256,
      binary: uvPayload.binaryPath,
      sha256: uvPayload.binarySha256,
      size: uvPayload.binarySize,
      license: uvPayload.license,
      notices: uvPayload.noticeDocuments,
      noticeInventory: {
        path: uvPayload.noticeInventoryPath,
        sha256: uvPayload.noticeInventorySha256,
      },
      noticeObligations: uvPayload.noticeObligations,
    })
    if (
      (await fingerprintSeaBuildInputs(repositoryRoot, env)) !==
      buildInputsSha256
    ) {
      throw new Error(
        'SEA build inputs changed during the build. Run it again.',
      )
    }
    const manifest = {
      schemaVersion: 1,
      buildInputsSha256,
      target: { os: target[0], arch: target[1], triple },
      application: { name: 'socket', version: appVersion },
      payloads,
      thirdPartyNotices: {
        rootDistribution: await listThirdPartyArtifacts(
          path.join(stage, 'dist'),
          'dist',
        ),
        externalDependencies: [],
      },
      runtimeRequirements: [
        {
          capability: 'coana',
          executable: 'java',
          resolution:
            'SOCKET_REACH_BUILD_JAVA_HOME, socket.json javaHome, sbt --java-home, JAVA_HOME or PATH',
          requirement:
            'A Java runtime for the build tool, to generate Socket facts for JVM projects.',
        },
        {
          capability: 'coana',
          executable: 'mvn',
          resolution: 'SOCKET_CLI_MAVEN_PATH',
          requirement: 'Maven, to generate Socket facts for Maven projects.',
        },
        {
          capability: 'coana',
          executable: 'gradle',
          resolution: 'SOCKET_CLI_GRADLE_PATH',
          requirement: 'Gradle, to generate Socket facts for Gradle projects.',
        },
        {
          capability: 'coana',
          executable: 'sbt',
          resolution: 'SOCKET_CLI_SBT_PATH',
          requirement: 'sbt, to generate Socket facts for sbt projects.',
        },
        {
          capability: 'coana',
          executable: 'dotnet',
          resolution: 'socket manifest dotnet --bin, socket.json bin or PATH',
          requirement:
            'A .NET SDK compatible with the selected project, to generate Socket facts for .NET projects.',
        },
      ],
      capabilities,
    }
    const manifestStage = path.join(stage, 'artifact.manifest.json')
    await fs.writeFile(manifestStage, `${JSON.stringify(manifest, null, 2)}\n`)
    await (mainOptions.publish ?? publishArtifactPair)({
      stagedBinary: output,
      stagedManifest: manifestStage,
      outputBinary: path.join(out, path.basename(output)),
      outputManifest: path.join(out, `socket-${triple}.manifest.json`),
      transactionDirectory: path.join(
        out,
        `.socket-sea-publish-${randomUUID()}`,
      ),
    })
    console.log(
      `Built ${path.join(out, path.basename(output))} with Node v${NODE_VERSION} (${triple})`,
    )
  } finally {
    try {
      if (stageDirectory) {
        await fs.rm(stageDirectory, { recursive: true, force: true })
      }
      if (temporaryNodeDirectory) {
        await fs.rm(temporaryNodeDirectory, {
          recursive: true,
          force: true,
        })
      }
    } finally {
      await releaseOutputLock()
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}

export { main, pinnedNode }
