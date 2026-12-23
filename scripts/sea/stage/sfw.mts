import { promises as fs } from 'node:fs'
import path from 'node:path'

import { validateNativeBinary } from './native-binary.mts'
import pins from './sfw-pins.json' with { type: 'json' }
import { firewallRepos } from '../../../src/paths/firewall.mts'
import { cachedDownload } from '../../../src/sea/download-cache.mts'
import {
  detectLinuxLibc,
  seaNativeToolPaths,
} from '../../../src/sea/paths/native-tools.mts'
import { downloadBytes } from '../download-bytes.mts'

type Edition = keyof typeof firewallRepos

export function sfwAsset(
  id: Edition,
  platform: string,
  arch: string,
  libc?: string,
) {
  const os =
    platform === 'darwin'
      ? 'macos'
      : platform === 'win32'
        ? 'windows'
        : platform
  const prefix =
    platform === 'linux' && (libc ?? detectLinuxLibc()) === 'musl'
      ? 'musl-'
      : ''
  const cpu = arch === 'x64' ? 'x86_64' : arch
  const name = `${id}-${prefix}${os}-${cpu}${platform === 'win32' ? '.exe' : ''}`
  if (!Object.hasOwn(pins.assets, name)) {
    throw new Error(`No Socket Firewall build for ${platform}-${arch}`)
  }
  return name as keyof typeof pins.assets
}

export async function stageSfw(
  stage: string,
  platform: string,
  arch: string,
  id: Edition,
  signal?: AbortSignal,
) {
  const name = sfwAsset(id, platform, arch)
  const sha256 = pins.assets[name]
  const repo = firewallRepos[id]
  const source = `https://github.com/SocketDev/${repo}/releases/download/v${pins.version}/${name}`
  const maxBytes = 256 * 1024 * 1024
  const bytes = await cachedDownload(
    source,
    { algorithm: 'sha256', digest: sha256, maxBytes, signal },
    () =>
      downloadBytes(source, {
        acceptedStatuses: [200],
        fetchOptions: { redirect: 'follow' },
        maxBytes,
        signal,
        timeoutMs: 120_000,
      }),
  )
  validateNativeBinary(bytes, platform, arch, id)
  const { binary, digest } = seaNativeToolPaths(id, platform)
  const file = path.join(stage, binary)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await Promise.all([
    fs.writeFile(file, bytes, { flag: 'wx', mode: 0o755 }),
    fs.writeFile(path.join(stage, digest), sha256 + '\n', { flag: 'wx' }),
  ])
  return {
    id,
    version: pins.version,
    binary,
    sha256,
    source,
    size: bytes.length,
  }
}
