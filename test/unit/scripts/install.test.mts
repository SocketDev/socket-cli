import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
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
const relayUrl = `https://install.socket.dev/cli/latest/${asset}`
const releaseApi = 'https://api.github.com/repos/SocketDev/socket-cli/releases'
const releasesUrl = 'https://github.com/SocketDev/socket-cli/releases'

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
case "$1" in -s) echo "$SOCKET_TEST_PLATFORM" ;; -m) echo "$SOCKET_TEST_ARCH" ;; esac
`,
      { mode: 0o755 },
    )
    writeFileSync(
      path.join(fixture, 'bin', 'curl'),
      `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$fixture/downloads"
if [ "$2" = '-w' ]; then shift 3; else shift; fi
url=$1
if [ "$url" = "$SOCKET_TEST_CURL_FAIL_URL" ]; then
  echo 'curl: (6) Could not resolve host' >&2
  exit 6
fi
case "$url" in
  '${relayUrl}'|https://install.socket.dev/cli/latest/socket-linux-x64-musl) source=latest ;;
  '${releaseApi}/tags/v${pin}') source=release ;;
  '${releaseApi}/tags/v${SEA_VERSION}') source=fallback ;;
  '${releasesUrl}'/download/*/'${asset}'|'${releasesUrl}'/download/*/socket-linux-x64-musl) source=binary ;;
  *) exit 1 ;;
esac
cp "$fixture/$source" "$3"
if [ "$source" = latest ]; then cat "$fixture/status"; fi
`,
      { mode: 0o755 },
    )
    writeFileSync(path.join(fixture, 'status'), '200')
  })

  afterEach(() => rmSync(fixture, { force: true, recursive: true }))

  function runInstaller({
    arch = 'arm64',
    failUrl = '',
    platform = 'Darwin',
    useSystemPath = true,
    version = '',
  } = {}) {
    const envPath = [
      path.join(fixture, 'bin'),
      useSystemPath && process.env.PATH,
    ]
      .filter(Boolean)
      .join(path.delimiter)
    return spawnSync('/bin/sh', [installer], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: envPath,
        SOCKET_CLI_VERSION: version,
        SOCKET_INSTALL_DIR: path.dirname(installed),
        SOCKET_TEST_CURL_FAIL_URL: failUrl,
        SOCKET_TEST_PLATFORM: platform,
        SOCKET_TEST_ARCH: arch,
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

  it.each([
    ['x86_64', 'musl libc', ''],
    ['arm64', 'musl libc', 'Linux ARM64 requires glibc.'],
    ['x86_64', 'unknown', 'Could not detect glibc or musl'],
  ])('checks Linux %s with %s before downloading', (arch, libc, error) => {
    const bin = path.join(fixture, 'bin')
    writeFileSync(path.join(bin, 'getconf'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    })
    writeFileSync(
      path.join(bin, 'ldd'),
      `#!/bin/sh\necho "${libc}" >&2\nexit 1\n`,
      {
        mode: 0o755,
      },
    )
    const name = 'socket-linux-x64-musl'
    writeRelease('latest', latest, { assets: [{ ...uploadedAsset, name }] })
    const result = runInstaller({ arch, platform: 'Linux' })
    if (error) {
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(error)
      expect(readFileSync(downloads, 'utf8')).toBe('')
    } else {
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(downloads, 'utf8')).toContain(
        `/download/v${latest}/${name}`,
      )
      expect(readFileSync(installed, 'utf8')).toBe(binary)
    }
  })

  it('refreshes completion after a verified upgrade', () => {
    const payload =
      '#!/bin/sh\nprintf "%s\\n" "$*" > "$fixture/completion-hook"\n# --internal-refresh-bash-completion\n'
    writeFileSync(path.join(fixture, 'binary'), payload)
    writeRelease('latest', latest, {
      assets: [
        {
          ...uploadedAsset,
          digest:
            'sha256:' + createHash('sha256').update(payload).digest('hex'),
        },
      ],
    })
    mkdirSync(path.dirname(installed))
    writeFileSync(installed, 'previous installation')
    const shim = path.join(fixture, 'bin', 'socket')
    // Resolve socket to the newly installed file even when the test runner
    // already has another build in its PATH.
    symlinkSync(installed, shim)
    const result = runInstaller()
    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(path.join(fixture, 'completion-hook'), 'utf8')).toBe(
      '--internal-refresh-bash-completion upgrade\n',
    )
  })

  it('uses the embedded pin while the relay route is rolling out', () => {
    writeFileSync(path.join(fixture, 'status'), '404')
    const result = runInstaller()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('Installed Socket CLI ' + SEA_VERSION)
  })

  it.each([
    ['curl', 'brew install curl'],
    ['jq', 'brew install jq'],
  ])(
    'shows macOS instructions for missing %s before trying the network',
    (tool, advice) => {
      rmSync(path.join(fixture, 'bin', tool), { force: true })
      const result = runInstaller({ useSystemPath: false })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(advice)
      expect(readFileSync(downloads, 'utf8')).toBe('')
    },
  )

  it.each([
    [
      'apt-get',
      'curl',
      'Install curl with sudo apt-get install curl and retry.',
    ],
    ['apk', 'jq', 'Install jq with sudo apk add jq and retry.'],
    ['dnf', 'jq', 'Install jq with sudo dnf install jq and retry.'],
    ['yum', 'curl', 'Install curl with sudo yum install curl and retry.'],
    ['zypper', 'jq', 'Install jq with sudo zypper install jq and retry.'],
    ['pacman', 'curl', 'Install curl with sudo pacman -S curl and retry.'],
    [
      'unknown',
      'jq',
      "Install jq with your Linux distribution's package manager and retry.",
    ],
  ])('uses the Linux %s guidance for missing %s', (manager, tool, advice) => {
    const bin = path.join(fixture, 'bin')
    rmSync(path.join(bin, tool), { force: true })
    writeFileSync(path.join(bin, 'getconf'), '#!/bin/sh\nexit 0\n', {
      mode: 0o755,
    })
    if (manager !== 'unknown') {
      writeFileSync(path.join(bin, manager), '#!/bin/sh\nexit 0\n', {
        mode: 0o755,
      })
    }

    const result = runInstaller({ platform: 'Linux', useSystemPath: false })
    expect(result.status).toBe(1)
    expect(result.stderr.trim()).toBe(`Socket CLI: ${advice}`)
    expect(readFileSync(downloads, 'utf8')).toBe('')
  })

  it.each([
    [
      'release lookup',
      relayUrl,
      '',
      'Could not reach https://install.socket.dev',
    ],
    [
      'pinned release metadata',
      `${releaseApi}/tags/v${pin}`,
      pin,
      `Verify the RC at ${releasesUrl}`,
    ],
    [
      'binary download',
      `${releasesUrl}/download/v${latest}/${asset}`,
      '',
      `Could not download ${asset} for ${latest}`,
    ],
  ])('reports curl failures during %s', (_phase, failUrl, version, advice) => {
    const result = runInstaller({ failUrl, version })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Could not resolve host')
    expect(result.stderr).toContain(advice)
    expect(result.stderr).toContain(
      'Check your network or proxy settings and retry.',
    )
  })

  it('stops when the relay is unavailable', () => {
    writeFileSync(path.join(fixture, 'status'), '503')
    const result = runInstaller()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Release lookup returned HTTP 503')
    expect(result.stderr).toContain('set SOCKET_CLI_VERSION to a published RC')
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
      const result = runInstaller({ version })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('Expected a version such as')
      expect(readFileSync(downloads, 'utf8')).toBe('')
    },
  )

  it('rejects a pinned release with a different tag', () => {
    writeRelease('release', latest)
    expect(runInstaller({ version: pin }).status).toBe(1)
    expect(readFileSync(downloads, 'utf8')).not.toContain('/download/')
  })

  it('installs the requested version', () => {
    const result = runInstaller({ version: pin })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('Installed Socket CLI ' + pin)
    expect(readFileSync(installed, 'utf8')).toBe(binary)
  })

  it('rejects a directory at the executable path', () => {
    mkdirSync(installed, { recursive: true })
    const result = runInstaller({ version: pin })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Install destination is a directory')
  })

  it('preserves the installed executable when the download checksum differs', () => {
    mkdirSync(path.dirname(installed))
    writeFileSync(installed, 'original')
    writeFileSync(path.join(fixture, 'binary'), 'bad download')
    const result = runInstaller({ version: pin })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Binary failed its SHA-256 check')
    expect(readFileSync(installed, 'utf8')).toBe('original')
  })
})
