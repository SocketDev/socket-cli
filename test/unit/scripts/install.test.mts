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

  beforeEach(() => {
    fixture = mkdtempSync(path.join(tmpdir(), 'socket-installer-'))
    installed = path.join(fixture, 'install', 'socket')
    mkdirSync(path.join(fixture, 'bin'))
    writeFileSync(path.join(fixture, 'binary'), binary)
    const release = {
      assets: [
        {
          digest: 'sha256:' + createHash('sha256').update(binary).digest('hex'),
          name: asset,
          state: 'uploaded',
        },
      ],
      draft: false,
      immutable: true,
      prerelease: true,
      tag_name: 'v' + pin,
    }
    writeFileSync(path.join(fixture, 'release'), JSON.stringify(release))
    writeFileSync(
      path.join(fixture, 'page'),
      JSON.stringify([{ ...release, tag_name: 'v' + latest }]),
    )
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
case "$2" in
  *'page=1') echo '[{"immutable":true,"prerelease":false}]' > "$4" ;;
  *'page=2') cp "$fixture/page" "$4" ;;
  */tags/v${pin}) cp "$fixture/release" "$4" ;;
  */download/v${latest}/${asset}|*/download/v${pin}/${asset}) cp "$fixture/binary" "$4" ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o755 },
    )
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

  it('finds the next page of releases and installs the matching executable', () => {
    const result = runInstaller()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Installed Socket CLI ' + latest)
    expect(readFileSync(installed, 'utf8')).toBe(binary)
    expect(statSync(installed).mode & 0o111).toBe(0o111)
  })

  it('installs the requested version', () => {
    const result = runInstaller(pin)
    expect(result.status).toBe(0)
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
