import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { publishAssets } from '../../../../scripts/release/native-assets.mts'
import { nativeTargets } from '../../../../scripts/release/packages.mts'
import { verifyBuild } from '../../../../scripts/release/provenance.mts'

const { run } = vi.hoisted(() => ({
  run: vi.fn<
    (command: string, args: string[], options?: { stdio?: unknown[] }) => string
  >(),
}))
vi.mock('node:child_process', () => ({ execFileSync: run }))
vi.mock('../../../../scripts/release/provenance.mts', () => ({
  verifyBuild: vi.fn(),
}))

const repo = 'SocketDev/socket-cli'
const id = '1'
const version = '2.1.1-rc.3'
const tag = `v${version}`
const sha = 'a'.repeat(40)
const bot = { login: 'github-actions[bot]' }
const endpoint = `repos/${repo}/releases/${id}`
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const files = nativeTargets.map(target => ({
  name: `socket-${target}${target.startsWith('win32-') ? '.exe' : ''}`,
  data: target,
}))
const checksum = {
  name: 'SHA256SUMS',
  data: files.map(({ data, name }) => `${hash(data)}  ${name}\n`).join(''),
}
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'native-asset-publish-'))
})

afterEach(() => {
  vi.resetAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

function makeRelease(checksumText = checksum.data) {
  return {
    id: Number(id),
    tag_name: tag,
    draft: true,
    prerelease: true,
    author: bot,
    assets: [...files, { ...checksum, data: checksumText }].map(
      ({ data, name }, index) => ({
        id: index + 10,
        name,
        data,
        state: 'uploaded',
        digest: `sha256:${hash(data)}`,
        uploader: bot,
      }),
    ),
  }
}

function mockDownloads(release: ReturnType<typeof makeRelease>) {
  run.mockImplementation((command, args, options) => {
    if (command === 'gh' && args[0] === 'api' && args[1] === endpoint) {
      return JSON.stringify(release)
    }
    const asset = release.assets.find(
      ({ id: assetId }) =>
        args[1] === `repos/${repo}/releases/assets/${assetId}`,
    )
    const destination = options?.stdio?.[1]
    if (
      command !== 'gh' ||
      args[0] !== 'api' ||
      args[2] !== '-H' ||
      args[3] !== 'Accept: application/octet-stream' ||
      !asset ||
      typeof destination !== 'number'
    ) {
      throw new Error('Expected a GitHub asset download')
    }
    writeFileSync(destination, asset.data)
    return ''
  })
  vi.mocked(verifyBuild).mockReturnValue(['42'])
}

it('uploads only files that are missing when a release is retried', async () => {
  const release = makeRelease()
  const existing = release.assets.slice(0, -1)
  for (const { data, name } of release.assets) {
    writeFileSync(join(dir, name), data)
  }
  run
    .mockReturnValueOnce(JSON.stringify({ ...release, assets: existing }))
    .mockReturnValueOnce('')
    .mockReturnValueOnce(JSON.stringify(release))

  await publishAssets('upload', repo, id, version, dir, sha)

  expect(run).toHaveBeenCalledTimes(3)
  expect(run).toHaveBeenNthCalledWith(1, 'gh', ['api', endpoint], {
    encoding: 'utf8',
  })
  expect(run).toHaveBeenNthCalledWith(3, 'gh', ['api', endpoint], {
    encoding: 'utf8',
  })
  expect(run).toHaveBeenNthCalledWith(
    2,
    'gh',
    ['release', 'upload', tag, '--repo', repo, join(dir, checksum.name)],
    { stdio: 'inherit' },
  )
})

it('checks existing downloads without uploading them again', async () => {
  const release = makeRelease()
  for (const { data, name } of release.assets) {
    writeFileSync(join(dir, name), data)
  }
  run.mockReturnValueOnce(JSON.stringify(release))

  await publishAssets('upload', repo, id, version, dir, sha)

  expect(run).toHaveBeenCalledExactlyOnceWith('gh', ['api', endpoint], {
    encoding: 'utf8',
  })
})

it('accepts downloads that share a build even when one has two attestations', async () => {
  mockDownloads(makeRelease())
  vi.mocked(verifyBuild).mockReturnValueOnce(['41', '42'])
  const output = join(dir, 'downloads')

  await publishAssets('verify', repo, id, version, output, sha)

  expect(verifyBuild).toHaveBeenCalledTimes(files.length + 1)
  expect(verifyBuild).toHaveBeenLastCalledWith(
    join(output, checksum.name),
    repo,
    sha,
  )
})

it('rejects downloads with no build in common across all files', async () => {
  mockDownloads(makeRelease())
  vi.mocked(verifyBuild)
    .mockReturnValueOnce(['40', '41'])
    .mockReturnValueOnce(['41', '42'])
    .mockReturnValueOnce(['40', '42'])

  await expect(
    publishAssets('verify', repo, id, version, join(dir, 'downloads'), sha),
  ).rejects.toThrow('No single build attested all files')
})

it('rejects a download that differs from the GitHub digest', async () => {
  const release = makeRelease()
  mockDownloads({
    ...release,
    assets: release.assets.map(asset =>
      asset.name === checksum.name ? { ...asset, data: 'changed' } : asset,
    ),
  })

  await expect(
    publishAssets('verify', repo, id, version, join(dir, 'downloads'), sha),
  ).rejects.toThrow(`GitHub digest mismatch for ${checksum.name}`)
})

it('rejects a checksum list that does not match the downloaded files', async () => {
  mockDownloads(makeRelease('stale'))

  await expect(
    publishAssets('verify', repo, id, version, join(dir, 'downloads'), sha),
  ).rejects.toThrow('Invalid SHA256SUMS')
})
