import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it, vi } from 'vitest'

import {
  checkRelease,
  prepare,
  saveOutput,
} from '../../../../scripts/release/native-assets.mts'
import {
  nativeTargets,
  releasePackagesForVersion,
} from '../../../../scripts/release/packages.mts'

vi.mock('node:child_process', { spy: true })

const version = '2.1.1-rc.3'
const tag = `v${version}`
const bot = { login: 'github-actions[bot]' }
const release = {
  id: 1,
  tag_name: tag,
  draft: true,
  prerelease: true,
  author: bot,
  assets: [],
}

it('saves binary output from the requested working directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-output-'))
  try {
    const bytes = Buffer.from([0, 13, 10, 255])
    const output = join(dir, 'output')
    writeFileSync(join(dir, 'fixture'), bytes)

    saveOutput(
      process.execPath,
      [
        '-e',
        "process.stdout.write(require('node:fs').readFileSync('fixture'))",
      ],
      output,
      dir,
    )

    expect(readFileSync(output)).toEqual(bytes)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('refuses to overwrite existing output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-output-'))
  try {
    const output = join(dir, 'output')
    const args = ['-e', "process.stdout.write('original')"]
    saveOutput(process.execPath, args, output)
    expect(() => saveOutput(process.execPath, args, output)).toThrow(/EEXIST/u)
    expect(readFileSync(output, 'utf8')).toBe('original')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each(['2.1.1-rc.1', '2.1.1-rc.2'])(
  'keeps the original packages and assets for %s',
  old => {
    const oldTag = `v${old}`
    const missing = checkRelease({ ...release, tag_name: oldTag }, oldTag, true)
    expect(missing).toHaveLength(6)
    expect(missing).not.toContain('socket-linux-x64-musl')
    expect(releasePackagesForVersion(old)).toHaveLength(6)
    expect(releasePackagesForVersion(old)).not.toContain(
      '@socketsecurity/socket-cli-linux-x64-musl',
    )
    expect(releasePackagesForVersion(version)).toContain(
      '@socketsecurity/socket-cli-linux-x64-musl',
    )
  },
)

it('uses the exact bytes in each npm package and writes portable checksums', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-files-'))
  try {
    mkdirSync(join(dir, 'native'))
    mkdirSync(join(dir, 'package'))
    const lines = nativeTargets.map(target => {
      const ext = target.startsWith('win32-') ? '.exe' : ''
      const file = `package/socket${ext}`
      writeFileSync(join(dir, file), target)
      execFileSync(
        'tar',
        [
          '-czf',
          `native/socketsecurity-socket-cli-${target}-${version}.tgz`,
          file,
        ],
        { cwd: dir },
      )
      return `${createHash('sha256').update(target).digest('hex')}  socket-${target}${ext}\n`
    })
    vi.mocked(execFileSync).mockClear()
    await prepare(dir, version)
    // An absolute Windows path can look like a remote archive to GNU tar.
    const tarCalls = vi
      .mocked(execFileSync)
      .mock.calls.filter(([command]) => command === 'tar')
    expect(tarCalls).toEqual(
      nativeTargets.map(target => [
        'tar',
        [
          '-xOzf',
          `socketsecurity-socket-cli-${target}-${version}.tgz`,
          target.startsWith('win32-') ? 'package/socket.exe' : 'package/socket',
        ],
        expect.objectContaining({ cwd: join(dir, 'native') }),
      ]),
    )
    const sums = readFileSync(join(dir, 'assets', 'SHA256SUMS'), 'utf8')
    expect(sums).toBe(lines.join(''))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('only resumes missing uploads and rejects manual or incomplete releases', () => {
  const missing = checkRelease(release, tag, true)
  expect(missing).toHaveLength(nativeTargets.length + 1)
  const assets = missing.map((name, id) => ({
    name,
    id,
    digest: 'sha256:abcd',
    state: 'uploaded',
    uploader: bot,
  }))
  const full = { ...release, assets }
  expect(checkRelease(full, tag, false)).toEqual([])
  expect(
    checkRelease({ ...release, assets: assets.slice(1) }, tag, true),
  ).toEqual([missing[0]])
  expect(() => checkRelease(release, tag, false)).toThrow('Missing files')
  expect(() => checkRelease({ ...full, draft: false }, tag, true)).toThrow()
  expect(() => checkRelease(full, 'v2.1.1-rc.4', false)).toThrow()
  expect(() =>
    checkRelease({ ...full, assets: [...assets, assets[0]!] }, tag, false),
  ).toThrow()
  assets[0]!.uploader = { login: 'someone' }
  expect(() => checkRelease(full, tag, false)).toThrow('Unexpected upload')
})
