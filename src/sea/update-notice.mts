import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import semver from 'semver'

import { nativeTarget } from './paths/native-tools.mts'

const repository = 'https://github.com/SocketDev/socket-cli/releases'
const releasesApi = 'https://api.github.com/repos/SocketDev/socket-cli/releases'
export const nativeUpdateCheckArg = '--socket-internal-refresh-native-update'
const day = 86_400_000

function isNativeRc(version: string): boolean {
  const parsed = semver.parse(version)
  return (
    parsed?.version === version &&
    parsed.major === 2 &&
    parsed.prerelease.length === 2 &&
    parsed.prerelease[0] === 'rc' &&
    typeof parsed.prerelease[1] === 'number'
  )
}

export function nativeUpdateAsset(
  platform: NodeJS.Platform,
  arch: string,
  libc?: 'glibc' | 'musl',
) {
  if (arch !== 'arm64' && arch !== 'x64') {
    return undefined
  }
  if (platform === 'win32') {
    return `socket-win32-${arch}.exe`
  }
  if (platform === 'linux' || (platform === 'darwin' && arch === 'arm64')) {
    const target = nativeTarget(platform, arch, libc)
    return target === 'linux-arm64-musl' ? undefined : `socket-${target}`
  }
  return undefined
}

interface Release {
  immutable?: boolean
  draft?: boolean
  prerelease?: boolean
  tag_name?: string
  assets?: Array<{ name: string; state: string; digest?: string }>
}

async function fetchReleasePage(page: number, signal: AbortSignal) {
  const response = await fetch(`${releasesApi}?per_page=100&page=${page}`, {
    signal,
  })
  if (!response.ok) {
    throw new Error(`Release lookup returned HTTP ${response.status}`)
  }
  const releases: unknown = await response.json()
  if (!Array.isArray(releases)) {
    throw new Error('Expected a list of GitHub releases')
  }
  return {
    releases,
    hasNext: response.headers.get('link')?.includes('rel="next"'),
  }
}

export async function latestBinaryUpdate(current: string, asset: string) {
  const signal = AbortSignal.timeout(2500)
  let latest = current
  // GitHub's /latest omits prereleases. Publication order can differ from version order.
  for (let page = 1; ; page += 1) {
    let result
    try {
      // eslint-disable-next-line no-await-in-loop -- Pagination follows the GitHub response.
      result = await fetchReleasePage(page, signal)
    } catch (error) {
      if (latest === current) {
        throw error
      }
      break
    }
    for (const release of result.releases as Release[]) {
      const tag = release?.tag_name
      if (
        release?.immutable !== true ||
        release.draft !== false ||
        release.prerelease !== true ||
        typeof tag !== 'string' ||
        !tag.startsWith('v')
      ) {
        continue
      }
      const version = tag.slice(1)
      if (
        isNativeRc(version) &&
        semver.gt(version, latest) &&
        Array.isArray(release.assets) &&
        release.assets.some(
          file =>
            file?.name === asset &&
            file.state === 'uploaded' &&
            typeof file.digest === 'string' &&
            /^sha256:[a-f0-9]{64}$/u.test(file.digest),
        )
      ) {
        latest = version
      }
    }
    if (!result.hasNext) {
      break
    }
  }
  return latest === current ? undefined : latest
}

function cachePaths(settings: string, current: string) {
  const asset = nativeUpdateAsset(process.platform, process.arch)
  if (!asset || !settings || !isNativeRc(current)) {
    return undefined
  }
  const prefix = path.join(settings, `update-check-${asset}-${current}`)
  return {
    asset,
    retry: prefix,
    notice: prefix + '.notice',
    lock: prefix + '.lock',
  }
}

// A detached copy of the native executable refreshes the cache without holding
// up a command or writing over an interactive prompt.
export function startNativeUpdateRefresh(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [nativeUpdateCheckArg], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

async function writeCacheFile(file: string, value: string) {
  const temp = `${file}.${randomUUID()}`
  try {
    await writeFile(temp, value, { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

export async function refreshNativeUpdate(current: string, settings: string) {
  const paths = cachePaths(settings, current)
  if (!paths) {
    return
  }
  try {
    const latest = await latestBinaryUpdate(current, paths.asset)
    if (latest) {
      await writeCacheFile(paths.notice, latest)
    } else {
      await rm(paths.notice, { force: true })
    }
    await writeCacheFile(paths.retry, String(Date.now() + day))
  } catch {
    await writeCacheFile(paths.retry, String(Date.now() + 15 * 60_000)).catch(
      () => {},
    )
  } finally {
    await rm(paths.lock, { force: true }).catch(() => {})
  }
}

export async function nativeUpdateNotice(
  current: string,
  settings: string,
  force: boolean,
  startRefresh = startNativeUpdateRefresh,
) {
  const paths = cachePaths(settings, current)
  if (!paths) {
    return undefined
  }
  try {
    const now = Date.now()
    const retryAt = Number(await readFile(paths.retry, 'utf8').catch(() => ''))
    if (force || !(retryAt > now && retryAt <= now + day)) {
      await mkdir(settings, { mode: 0o700, recursive: true })
      // Reclaim a refresh interrupted before it could release its lock.
      const lock = await stat(paths.lock).catch(() => undefined)
      if (lock && now - lock.mtimeMs > 15 * 60_000) {
        await rm(paths.lock, { force: true })
      }
      const acquired = await writeFile(paths.lock, '', {
        flag: 'wx',
        mode: 0o600,
      }).then(
        () => true,
        () => false,
      )
      if (acquired) {
        if (force) {
          await refreshNativeUpdate(current, settings)
        } else {
          try {
            await startRefresh()
          } catch {
            await rm(paths.lock, { force: true })
          }
        }
      }
    }
    const latest = await readFile(paths.notice, 'utf8')
    if (isNativeRc(latest) && semver.gt(latest, current)) {
      // Exclusive creation prevents duplicate notices across Windows processes.
      await writeFile(`${paths.notice}.${latest}.shown`, '', {
        flag: 'wx',
        mode: 0o600,
      })
      return `Socket ${current} → ${latest}. Get the native binary: ${repository}/tag/v${latest}`
    }
  } catch {
    // A missing or already shown notice must leave the command usable.
  }
  return undefined
}
