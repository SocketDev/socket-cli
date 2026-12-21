import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  readReleaseCommits,
  readReleaseHistory,
  readTaggedPrereleaseVersions,
} from '../../../../scripts/release/history.mts'
import {
  prepareRelease,
  prepareStableChangelog,
  writeManifestVersion,
  writePairedPrerelease,
} from '../../../../scripts/release/prepare.mts'

vi.mock('../../../../scripts/release/history.mts', () => ({
  readReleaseCommits: vi.fn(),
  readReleaseHistory: vi.fn(),
  readTaggedPrereleaseVersions: vi.fn(),
}))

describe('writeManifestVersion', () => {
  it('rewrites the top-level version field, leaving everything else byte-for-byte', () => {
    const raw = [
      '{',
      '  "name": "socket",',
      '  "version": "1.1.159",',
      '  "description": "CLI for Socket.dev"',
      '}',
      '',
    ].join('\n')
    expect(writeManifestVersion(raw, '1.1.160')).toBe(
      raw.replace('1.1.159', '1.1.160'),
    )
  })

  // The prior `^(\s*"version":\s*")[^"]*(")/m` anchor required the field to
  // start a line. A minified (or otherwise reformatted) manifest still
  // parses fine with JSON.parse, but broke that anchor and threw a false
  // "no top-level version line" error — this is the exact failure this repo
  // has hit intermittently on CI. The unanchored, non-multiline pattern
  // matches the first "version": "…" occurrence regardless of surrounding
  // whitespace.
  it('rewrites the version field even when the manifest is minified', () => {
    const raw = '{"name":"socket","version":"1.1.159","private":false}'
    expect(writeManifestVersion(raw, '1.1.160')).toBe(
      '{"name":"socket","version":"1.1.160","private":false}',
    )
  })

  // A manifest already sitting on the target rewrites to itself. The prior
  // `replaced === raw` guard read that no-op as a missing field and failed the
  // release with "no top-level version line" for a manifest whose version was
  // present and well-formed — the exact failure that broke the 1.1.160 run,
  // where a hand-written bump had already put 1.1.160 in the manifest.
  it('is a no-op when the manifest already holds the target version', () => {
    const raw = [
      '{',
      '  "name": "socket",',
      '  "version": "1.1.160",',
      '  "description": "CLI for Socket.dev"',
      '}',
      '',
    ].join('\n')
    expect(writeManifestVersion(raw, '1.1.160')).toBe(raw)
  })

  it('throws when the manifest has no version field', () => {
    const raw = '{\n  "name": "socket"\n}\n'
    expect(() => writeManifestVersion(raw, '1.1.160')).toThrow(
      /could not rewrite the package\.json version field/,
    )
  })

  it('ignores a build dependency version when the top-level version is missing', () => {
    const raw =
      '{"socket":{"build":{"dependencies":{"coana":{"version":"15.16.0"}}}}}'
    expect(() => writeManifestVersion(raw, '1.1.160')).toThrow(
      /could not rewrite the package\.json version field/,
    )
  })

  it('throws when the version field is already empty', () => {
    const raw = '{\n  "name": "socket",\n  "version": ""\n}\n'
    expect(() => writeManifestVersion(raw, '1.1.160')).toThrow(
      /could not rewrite the package\.json version field/,
    )
  })
})

describe('writePairedPrerelease', () => {
  it.each([
    '{"name":"socket","version":"1.19.0","private":false}',
    '{\n  "name": "socket",\n  "version": "1.19.0",\n  "private": false\n}\n',
  ])(
    'sets and updates the RC without changing the stable manifest version',
    raw => {
      const initial = writePairedPrerelease(raw, '2.1.0-rc.0')
      expect(JSON.parse(initial)).toEqual({
        ...JSON.parse(raw),
        socket: { publish: { sea: { version: '2.1.0-rc.0' } } },
      })
      expect(writePairedPrerelease(initial, '2.1.0-rc.1')).toBe(
        initial.replace('2.1.0-rc.0', '2.1.0-rc.1'),
      )
    },
  )

  it('moves a legacy RC field without changing the Coana pin', () => {
    const build = { dependencies: { coana: { version: '15.16.0' } } }
    const raw = JSON.stringify({
      version: '1.19.0',
      socketCliPrereleaseVersion: '2.1.1-rc.2',
      socket: { build },
    })
    expect(JSON.parse(writePairedPrerelease(raw, '2.1.1-rc.3'))).toEqual({
      version: '1.19.0',
      socket: { build, publish: { sea: { version: '2.1.1-rc.3' } } },
    })
  })
})

const stable = '1.18.0'
const stableNext = '1.18.1'
const originalChangelog =
  '# Changelog\n\n## [Unreleased]\n\n### Fixed\n- Handle a missing executable.\n'

describe('prepareStableChangelog', () => {
  const options = {
    date: '2026-12-02',
    repositoryUrl: 'git+https://github.com/SocketDev/socket-cli.git',
    version: stableNext,
    commits: [
      {
        breaking: false,
        description: 'repair the launcher',
        hash: '1234567',
        scope: undefined,
        type: 'fix',
      },
    ],
  }

  it('promotes handwritten notes with the stable release heading', () => {
    const result = prepareStableChangelog({
      ...options,
      changelog: originalChangelog,
    })

    expect(result.source).toBe('unreleased')
    expect(result.section).toBe(
      '## [1.18.1](https://github.com/SocketDev/socket-cli/releases/tag/v1.18.1) - 2026-12-02\n\n### Fixed\n- Handle a missing executable.',
    )
    expect(result.changelog).not.toContain('[Unreleased]')
  })

  it('uses commit-derived notes when no handwritten notes exist', () => {
    const result = prepareStableChangelog({
      ...options,
      changelog: '# Changelog\n\n## [1.18.0]\n',
    })

    expect(result.source).toBe('derived')
    expect(result.section).toBe(
      '## [1.18.1](https://github.com/SocketDev/socket-cli/releases/tag/v1.18.1) - 2026-12-02\n\n- fix: repair the launcher',
    )
    expect(result.changelog).toContain('## [1.18.0]')
  })
})

function registryVersions(versions: readonly string[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        'dist-tags': { latest: stable },
        versions: Object.fromEntries(versions.map(version => [version, {}])),
      }),
    ),
  )
}

describe('prepareRelease', () => {
  let root: string
  let manifestPath: string
  let changelogPath: string

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'socket-release-prepare-'))
    manifestPath = path.join(root, 'package.json')
    changelogPath = path.join(root, 'CHANGELOG.md')
    mkdirSync(path.join(root, 'scripts'))
    writeFileSync(
      path.join(root, 'scripts/install.sh'),
      '  default_version=2.1.0-rc.0\n',
    )
    mkdirSync(path.join(root, '.config'))
    writeFileSync(
      path.join(root, '.config', 'release.json'),
      JSON.stringify({
        mode: 'prerelease-only',
        versionHint: '2.1.0',
        identifier: 'rc',
        distTag: 'rc-2.1.0',
      }),
    )
    writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'socket',
        version: '0.0.0',
        private: true,
        socket: { publish: { npm: { version: stable } } },
      }),
    )
    writeFileSync(changelogPath, originalChangelog)

    registryVersions([stable, '2.1.0'])
    vi.mocked(readReleaseHistory).mockResolvedValue({
      anchorRef: `v${stable}`,
      reservedVersions: [`v${stable}`],
      tagVersions: [`v${stable}`],
    })
    vi.mocked(readReleaseCommits).mockResolvedValue('')
    vi.mocked(readTaggedPrereleaseVersions).mockReset().mockResolvedValue([])
    vi.stubEnv('SOCKET_CLI_RELEASE_LANE', 'paired')
    vi.stubEnv('SOCKET_CLI_RELEASE_MAJOR', undefined)
    vi.stubEnv('GITHUB_OUTPUT', undefined)
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true, force: true })
  })

  it('prepares both versions and writes only the stable changelog', async () => {
    await prepareRelease([], root)

    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toEqual({
      name: 'socket',
      version: '0.0.0',
      private: true,
      socket: {
        publish: {
          npm: { version: stableNext },
          sea: { version: '2.1.0-rc.1' },
        },
      },
    })
    const sections = readFileSync(changelogPath, 'utf8').split(/^## /mu)
    expect(
      sections.find(section => section.startsWith(`[${stableNext}]`)),
    ).toContain('- Handle a missing executable.')
    expect(sections.some(section => section.startsWith('[2.1.0-rc.'))).toBe(
      false,
    )
    expect(sections.some(section => section.startsWith('[Unreleased]'))).toBe(
      false,
    )
  })

  it.each([
    {
      published: '2.1.0-rc.7',
      reserved: '2.1.0-rc.5',
      prepared: '2.1.0-rc.6',
      expected: '2.1.0-rc.8',
    },
    {
      published: '2.1.0-rc.5',
      reserved: '2.1.0-rc.7',
      prepared: '2.1.0-rc.6',
      expected: '2.1.0-rc.8',
    },
  ])(
    'uses the next unreserved RC ($published, $reserved, $prepared)',
    async ({ expected, prepared, published, reserved }) => {
      registryVersions([stable, published])
      vi.mocked(readTaggedPrereleaseVersions).mockResolvedValue([reserved])
      writeFileSync(
        manifestPath,
        JSON.stringify({
          name: 'socket',
          version: stable,
          socket: { publish: { sea: { version: prepared } } },
        }),
      )

      await prepareRelease([], root)
      expect(readFileSync(path.join(root, 'scripts/install.sh'), 'utf8')).toBe(
        `  default_version=${expected}\n`,
      )

      expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toMatchObject({
        version: '0.0.0',
        private: true,
        socket: {
          publish: { npm: { version: stableNext }, sea: { version: expected } },
        },
      })
    },
  )

  it('rejects a paired release when the next RC is already prepared', async () => {
    const manifest = JSON.stringify({
      name: 'socket',
      version: stable,
      socket: { publish: { sea: { version: '2.1.0-rc.1' } } },
    })
    writeFileSync(manifestPath, manifest)

    await expect(prepareRelease([], root)).rejects.toThrow(
      /2\.1\.0-rc\.1 is already prepared.*v1\.x.*v2-rc/u,
    )
    expect(readFileSync(manifestPath, 'utf8')).toBe(manifest)
    expect(readFileSync(changelogPath, 'utf8')).toBe(originalChangelog)
  })

  it('reports both versions in a dry run without writing either file', async () => {
    registryVersions([stable, '2.1.0-rc.9'])
    const originalManifest = readFileSync(manifestPath, 'utf8')

    await prepareRelease(['--dry-run'], root)

    expect(process.stdout.write).toHaveBeenCalledWith(
      expect.stringMatching(/## \[1\.18\.1\]/u),
    )
    expect(process.stdout.write).toHaveBeenCalledWith(
      expect.stringContaining('paired native prerelease 2.1.0-rc.10'),
    )
    expect(process.stdout.write).not.toHaveBeenCalledWith(
      expect.stringContaining('## [2.1.0-rc.0]'),
    )
    expect(readFileSync(manifestPath, 'utf8')).toBe(originalManifest)
    expect(readFileSync(changelogPath, 'utf8')).toBe(originalChangelog)
  })

  it('prepares v1.x by itself without advancing a pending RC', async () => {
    vi.stubEnv('SOCKET_CLI_RELEASE_LANE', 'v1.x')
    writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'socket',
        version: stable,
        socket: { publish: { sea: { version: '2.1.0-rc.4' } } },
      }),
    )

    await prepareRelease([], root)

    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toEqual({
      name: 'socket',
      version: '0.0.0',
      private: true,
      socket: {
        publish: {
          npm: { version: stableNext },
          sea: { version: '2.1.0-rc.4' },
        },
      },
    })
    expect(readTaggedPrereleaseVersions).not.toHaveBeenCalled()
    const changelog = readFileSync(changelogPath, 'utf8')
    expect(changelog).toContain(`## [${stableNext}]`)
    expect(changelog).not.toContain('## [2.1.0-rc.')
  })

  it('keeps an unpublished RC1 ready without opening another release PR', async () => {
    vi.stubEnv('SOCKET_CLI_RELEASE_LANE', 'v2-rc')
    const output = path.join(root, 'release-output')
    vi.stubEnv('GITHUB_OUTPUT', output)
    const raw = JSON.stringify({
      name: 'socket',
      version: stable,
      socket: { publish: { sea: { version: '2.1.0-rc.1' } } },
    })
    writeFileSync(manifestPath, raw)

    await prepareRelease([], root)

    expect(readFileSync(output, 'utf8')).toContain('already-prepared=true')
    expect(readFileSync(manifestPath, 'utf8')).toBe(raw)
  })

  it('prepares v2-rc by itself while preserving the npm release version', async () => {
    vi.stubEnv('SOCKET_CLI_RELEASE_LANE', 'v2-rc')

    await prepareRelease([], root)

    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toEqual({
      name: 'socket',
      version: '0.0.0',
      private: true,
      socket: {
        publish: { npm: { version: stable }, sea: { version: '2.1.0-rc.1' } },
      },
    })
    expect(readFileSync(changelogPath, 'utf8')).toBe(originalChangelog)
  })

  it('updates the installer pin on an RC-only digit rollover', async () => {
    vi.stubEnv('SOCKET_CLI_RELEASE_LANE', 'v2-rc')
    registryVersions([stable, '2.1.0-rc.9'])
    await prepareRelease([], root)
    expect(
      JSON.parse(readFileSync(manifestPath, 'utf8')).socket.publish.sea.version,
    ).toBe('2.1.0-rc.10')
    expect(readFileSync(path.join(root, 'scripts/install.sh'), 'utf8')).toBe(
      '  default_version=2.1.0-rc.10\n',
    )
    expect(readFileSync(changelogPath, 'utf8')).toBe(originalChangelog)
  })

  it('takes the native major from the configured prerelease hint', async () => {
    vi.stubEnv('SOCKET_CLI_RELEASE_LANE', 'v2-rc')
    vi.stubEnv('SOCKET_CLI_RELEASE_MAJOR', '2')
    writeFileSync(
      path.join(root, '.config', 'release.json'),
      JSON.stringify({
        mode: 'prerelease-only',
        versionHint: '3.4.0',
        identifier: 'rc',
        distTag: 'rc-3.4.0',
      }),
    )
    vi.mocked(readTaggedPrereleaseVersions).mockResolvedValue(['3.4.0-rc.1'])

    await prepareRelease([], root)

    expect(readReleaseHistory).toHaveBeenCalledWith(root, stable, 3, stable)
    expect(readTaggedPrereleaseVersions).toHaveBeenCalledWith(
      root,
      '3.4.0',
      'rc',
    )
    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toEqual({
      name: 'socket',
      version: '0.0.0',
      private: true,
      socket: {
        publish: { npm: { version: stable }, sea: { version: '3.4.0-rc.2' } },
      },
    })
    expect(readFileSync(changelogPath, 'utf8')).toBe(originalChangelog)
  })
})
