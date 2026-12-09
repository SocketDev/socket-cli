import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { SEA_VERSION } from '../../../src/sea/version.mts'

const installer = fileURLToPath(
  new URL('../../../scripts/install.sh', import.meta.url),
)
const binary = 'test executable\n'
const asset = 'socket-darwin-arm64'
const latest = '9.9.9-rc.2'
const pin = '1.2.3-rc.1'

describe.skipIf(process.platform === 'win32')('native shell installer', () => {
  let fixture: string
  let installed: string
  let downloads: string
  const uploadedAsset = {
    digest: 'sha256:' + createHash('sha256').update(binary).digest('hex'),
    name: asset,
    state: 'uploaded',
  }

  function releaseFor(version: string) {
    return {
      assets: [uploadedAsset],
      draft: false,
      immutable: true,
      prerelease: true,
      tag_name: 'v' + version,
    }
  }

  function writeRelease(
    file: string,
    version: string,
    override: Record<string, unknown> = {},
  ) {
    writeFileSync(
      path.join(fixture, file),
      JSON.stringify({ ...releaseFor(version), ...override }),
    )
  }

  beforeEach(() => {
    fixture = mkdtempSync(path.join(tmpdir(), 'socket-installer-'))
    installed = path.join(fixture, 'install', 'socket')
    downloads = path.join(fixture, 'downloads')
    writeFileSync(downloads, '')
    mkdirSync(path.join(fixture, 'bin'))
    writeFileSync(path.join(fixture, 'binary'), binary)
    writeRelease('release', pin)
    writeRelease('fallback', SEA_VERSION)
    writeRelease('latest', latest)
    writeFileSync(
      path.join(fixture, 'bin', 'uname'),
      `#!/bin/sh
case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac
`,
      { mode: 0o755 },
    )
    writeFileSync(
      path.join(fixture, 'bin', 'curl'),
      `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$fixture/downloads"
if [ "$2" = '-w' ]; then
  [ "$4" = "https://install.socket.dev/cli/latest/${asset}" ] || exit 1
  cp "$fixture/latest" "$6"
  cat "$fixture/status"
  exit
fi
case "$2" in
  */tags/v${pin}) cp "$fixture/release" "$4" ;;
  */tags/v${SEA_VERSION}) cp "$fixture/fallback" "$4" ;;
  */download/v${latest}/${asset}|*/download/v${pin}/${asset}|*/download/v${SEA_VERSION}/${asset}) cp "$fixture/binary" "$4" ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o755 },
    )
    writeFileSync(path.join(fixture, 'status'), '200')
  })

  afterEach(() => rmSync(fixture, { force: true, recursive: true }))

  function runInstaller(version = '') {
    return spawnSync('sh', [installer], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: path.join(fixture, 'bin') + path.delimiter + process.env.PATH,
        SOCKET_CLI_VERSION: version,
        SOCKET_INSTALL_DIR: path.dirname(installed),
        fixture,
      },
    })
  }

  it('installs the verified executable from cached release metadata', () => {
    const result = runInstaller()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('Installed Socket CLI ' + latest)
    expect(readFileSync(installed, 'utf8')).toBe(binary)
    expect(statSync(installed).mode & 0o111).toBe(0o111)
  })

  it('uses the embedded pin while the relay route is rolling out', () => {
    writeFileSync(path.join(fixture, 'status'), '404')
    const result = runInstaller()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('Installed Socket CLI ' + SEA_VERSION)
  })

  it('stops when the relay is unavailable', () => {
    writeFileSync(path.join(fixture, 'status'), '503')
    const result = runInstaller()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Release lookup returned HTTP 503')
  })

  it.each([
    ['draft', { draft: true }],
    ['mutable', { immutable: false }],
    ['invalid tag', { tag_name: 'v1.2.3-rc.1/other' }],
    ['tag without v', { tag_name: latest }],
    ['tag with trailing newline', { tag_name: 'v' + latest + '\n' }],
    ['tag with leading zero', { tag_name: 'v01.2.3-rc.1' }],
    ['tag with leading zero in RC', { tag_name: 'v1.2.3-rc.01' }],
    ['tag with build suffix', { tag_name: 'v' + latest + '+build' }],
    ['missing asset', { assets: [] }],
    ['asset map instead of a list', { assets: { asset: uploadedAsset } }],
    [
      'digest with trailing newline',
      { assets: [{ ...uploadedAsset, digest: uploadedAsset.digest + '\n' }] },
    ],
    [
      'invalid digest',
      { assets: [{ ...uploadedAsset, digest: 'sha256:abc' }] },
    ],
    [
      'duplicate uploaded assets',
      { assets: [uploadedAsset, { ...uploadedAsset, digest: 'sha256:abc' }] },
    ],
  ] as const)('rejects %s relay metadata', (_label, override) => {
    writeRelease('latest', latest, override)
    expect(runInstaller().status).toBe(1)
    expect(readFileSync(downloads, 'utf8')).not.toContain('/download/')
  })

  it('rejects multiple JSON documents before downloading', () => {
    const target = path.join(fixture, 'latest')
    writeFileSync(target, JSON.stringify(releaseFor(latest)) + '\nnull')
    expect(runInstaller().status).toBe(1)
    expect(readFileSync(downloads, 'utf8')).not.toContain('/download/')
  })

  it.each(['v1.2.3-rc.1', '1.2.3', '1.2.3-rc.01', '1.2.3-rc.1\n'])(
    'rejects invalid pin %j before reaching GitHub',
    version => {
      const result = runInstaller(version)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('Expected a version such as')
      expect(readFileSync(downloads, 'utf8')).toBe('')
    },
  )

  it('rejects a pinned release with a different tag', () => {
    writeRelease('release', latest)
    expect(runInstaller(pin).status).toBe(1)
    expect(readFileSync(downloads, 'utf8')).not.toContain('/download/')
  })

  it('installs the requested version', () => {
    const result = runInstaller(pin)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('Installed Socket CLI ' + pin)
    expect(readFileSync(installed, 'utf8')).toBe(binary)
  })

  it('rejects a directory at the executable path', () => {
    mkdirSync(installed, { recursive: true })
    const result = runInstaller(pin)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Install destination is a directory')
  })

  it('preserves the installed executable when the download checksum differs', () => {
    mkdirSync(path.dirname(installed))
    writeFileSync(installed, 'original')
    writeFileSync(path.join(fixture, 'binary'), 'bad download')
    const result = runInstaller(pin)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Binary failed its SHA-256 check')
    expect(readFileSync(installed, 'utf8')).toBe('original')
  })
})
