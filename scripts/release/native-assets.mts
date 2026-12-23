import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  createReadStream,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { nativeTargetsForVersion, releaseBuildTarget } from './packages.mts'
import { verifyBuild } from './provenance.mts'

const bot = 'github-actions[bot]'
const sums = 'SHA256SUMS'

function filesForVersion(version: string) {
  return nativeTargetsForVersion(version).map(target => ({
    target,
    name: `socket-${target}${target.startsWith('win32-') ? '.exe' : ''}`,
  }))
}

interface Asset {
  id: number
  name: string
  state: string
  digest: string
  uploader: { login: string }
}

interface Release {
  id: number
  tag_name: string
  draft: boolean
  prerelease: boolean
  author: { login: string }
  assets: Asset[]
}

export function saveOutput(
  command: string,
  args: string[],
  path: string,
  cwd?: string,
) {
  const fd = openSync(path, 'wx')
  try {
    execFileSync(command, args, { cwd, stdio: ['ignore', fd, 'inherit'] })
  } finally {
    closeSync(fd)
  }
}

async function digest(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

async function checksums(dir: string, version: string) {
  const lines = await Promise.all(
    filesForVersion(version).map(
      async ({ name }) => `${await digest(join(dir, name))}  ${name}\n`,
    ),
  )
  return lines.join('')
}

// Extract only the binary. Never unpack a package tree or run its code.
export async function prepare(dir: string, version: string) {
  const assets = join(dir, 'assets')
  const native = join(dir, 'native')
  mkdirSync(assets)
  for (const { name, target } of filesForVersion(version)) {
    // GNU tar treats a drive letter in the archive path as a remote host.
    const archive = `socketsecurity-socket-cli-${target}-${version}.tgz`
    const entry = name.endsWith('.exe')
      ? 'package/socket.exe'
      : 'package/socket'
    saveOutput('tar', ['-xOzf', archive, entry], join(assets, name), native)
  }
  writeFileSync(join(assets, sums), await checksums(assets, version))
}

export function checkRelease(
  release: Release,
  tag: string,
  uploading: boolean,
) {
  if (
    release.author.login !== bot ||
    release.tag_name !== tag ||
    !release.prerelease ||
    (uploading && !release.draft)
  ) {
    throw new Error(`Expected a workflow prerelease for ${tag}.`)
  }
  const names = filesForVersion(tag.slice(1)).map(file => file.name)
  const missing = new Set([...names, sums])
  for (const asset of release.assets) {
    if (
      !missing.delete(asset.name) ||
      asset.state !== 'uploaded' ||
      asset.uploader.login !== bot
    ) {
      throw new Error(`Unexpected upload for ${tag}: ${asset.name}.`)
    }
  }
  if (!uploading && missing.size) {
    throw new Error(`Missing files for ${tag}: ${[...missing].join(', ')}.`)
  }
  return [...missing]
}

export async function publishAssets(
  mode: 'upload' | 'verify',
  repo: string,
  id: string,
  version: string,
  dir: string,
  sha: string,
) {
  const endpoint = `repos/${repo}/releases/${id}`
  const readRelease = (): Release =>
    JSON.parse(execFileSync('gh', ['api', endpoint], { encoding: 'utf8' }))
  const tag = `v${version}`
  const upload = mode === 'upload'
  let release = readRelease()
  const missing = checkRelease(release, tag, upload)
  if (missing.length) {
    // A retry can fill gaps but must never replace an existing file.
    execFileSync(
      'gh',
      [
        'release',
        'upload',
        tag,
        '--repo',
        repo,
        ...missing.map(name => join(dir, name)),
      ],
      { stdio: 'inherit' },
    )
    release = readRelease()
    checkRelease(release, tag, false)
  }
  if (!upload) {
    mkdirSync(dir)
  }
  let commonRuns: string[] | undefined
  for (const asset of release.assets) {
    const path = join(dir, asset.name)
    if (!upload) {
      saveOutput(
        'gh',
        [
          'api',
          `repos/${repo}/releases/assets/${asset.id}`,
          '-H',
          'Accept: application/octet-stream',
        ],
        path,
      )
      const runs = verifyBuild(path, repo, sha)
      commonRuns = commonRuns
        ? commonRuns.filter(run => runs.includes(run))
        : runs
      if (!commonRuns.length) {
        throw new Error(`No single build attested all files for ${tag}.`)
      }
    }
    // eslint-disable-next-line no-await-in-loop -- Validate one large file at a time.
    if (asset.digest !== `sha256:${await digest(path)}`) {
      throw new Error(`GitHub digest mismatch for ${asset.name}.`)
    }
  }
  if (
    readFileSync(join(dir, sums), 'utf8') !== (await checksums(dir, version))
  ) {
    throw new Error(`Invalid ${sums} for ${tag}.`)
  }
}

if (import.meta.main) {
  const [mode, version, dir, repo, id, sha] = process.argv.slice(2)
  if (!version || releaseBuildTarget(version) !== 'sea' || !dir) {
    throw new Error('Expected a native version and output directory.')
  }
  if (mode === 'prepare') {
    await prepare(dir, version)
  } else if (
    (mode === 'upload' || mode === 'verify') &&
    repo &&
    id &&
    /^\d+$/u.test(id) &&
    sha &&
    /^[a-f0-9]{40}$/u.test(sha)
  ) {
    await publishAssets(mode, repo, id, version, dir, sha)
  } else {
    throw new Error('Expected a repository, release ID and build commit.')
  }
}
