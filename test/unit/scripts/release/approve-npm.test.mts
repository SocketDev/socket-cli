import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  pnpmStageInvocation,
  stageActionForStatus,
  validateStage,
  verifyTaggedReleaseManifest,
} from '../../../../scripts/release/approve-npm.mts'
import { releasePackagesForVersion } from '../../../../scripts/release/packages.mts'

const policy = {
  mode: 'prerelease-only',
  identifier: 'rc',
  versionHint: '2.1.0',
  distTag: 'rc-2.1.0',
} as const

const id = '12345678-1234-4123-8123-123456789abc'

describe('npm stage approval', () => {
  it('validates stage identity and supported release package names', () => {
    expect(
      validateStage(
        {
          id,
          packageName: 'socket',
          version: '1.14.2',
          tag: 'latest',
          status: 'staged',
        },
        id,
        policy,
      ),
    ).toEqual({ name: 'socket', version: '1.14.2' })
    expect(() =>
      validateStage(
        { id, packageName: 'other', version: '1.14.2' },
        id,
        policy,
      ),
    ).toThrow('Unexpected npm package')
    expect(() =>
      validateStage({ id, packageName: 'socket', version: 'bad' }, id, policy),
    ).toThrow('stage ID, package, or version is invalid')
    expect(() =>
      validateStage(
        { id, packageName: '@socketsecurity/cli', version: '2.1.0-rc.2' },
        id,
        policy,
      ),
    ).toThrow('Unexpected npm package')
  })

  it('checks the immutable npm tag for each prerelease package before approval', () => {
    for (const packageName of releasePackagesForVersion('2.1.0-rc.2')) {
      const stage = {
        id,
        packageName,
        version: '2.1.0-rc.2',
        status: 'awaiting_approval',
      }
      expect(validateStage({ ...stage, tag: 'rc-2.1.0' }, id, policy)).toEqual({
        name: packageName,
        version: stage.version,
      })
      for (const tag of ['latest', undefined]) {
        expect(() => validateStage({ ...stage, tag }, id, policy)).toThrow(
          'Expected npm stage dist-tag rc-2.1.0',
        )
      }
    }
  })

  it('matches a stable stage to the version recorded by the private manifest', () => {
    expect(() =>
      verifyTaggedReleaseManifest(
        {
          name: 'socket',
          version: '0.0.0',
          private: true,
          socket: { publish: { npm: { version: '1.23.0' } } },
        },
        { name: 'socket', version: '1.23.0' },
      ),
    ).not.toThrow()
  })

  it('matches an RC stage to the prerelease version recorded by the tagged manifest', () => {
    const stage = { name: 'socket', version: '2.1.0-rc.2' }
    expect(() =>
      verifyTaggedReleaseManifest(
        { name: 'socket', version: stage.version },
        stage,
      ),
    ).not.toThrow()
    expect(() =>
      verifyTaggedReleaseManifest(
        {
          name: 'socket',
          version: '1.18.1',
          socket: { publish: { sea: { version: stage.version } } },
        },
        stage,
      ),
    ).not.toThrow()
    expect(() =>
      verifyTaggedReleaseManifest(
        {
          name: 'socket',
          version: '1.18.1',
          socketCliPrereleaseVersion: '2.1.0-rc.1',
        },
        stage,
      ),
    ).toThrow('Tag v2.1.0-rc.2 does not contain socket@2.1.0-rc.2')
    expect(() =>
      verifyTaggedReleaseManifest(
        {
          name: 'socket',
          version: '1.18.1',
          socketCliPrereleaseVersion: '1.18.0',
        },
        { name: 'socket', version: '1.18.0' },
      ),
    ).toThrow('Tag v1.18.0 does not contain socket@1.18.0')
  })

  it('does not approve an RC using the npm version of a paired manifest', () => {
    const stage = { name: 'socket', version: '2.1.0-rc.2' }
    const manifest = {
      name: 'socket',
      version: '0.0.0',
      socket: {
        publish: {
          npm: { version: stage.version },
          sea: { version: '2.1.0-rc.1' },
        },
      },
    }
    expect(() => verifyTaggedReleaseManifest(manifest, stage)).toThrow(
      'Tag v2.1.0-rc.2 does not contain socket@2.1.0-rc.2',
    )
  })

  it('maps npm states to safe retry, approval, finalization, and burn actions', () => {
    expect(stageActionForStatus('validating')).toBe('wait')
    expect(stageActionForStatus('staged')).toBe('approve')
    expect(stageActionForStatus('awaiting_approval')).toBe('approve')
    expect(stageActionForStatus('published')).toBe('finalize')
    expect(stageActionForStatus('blocked')).toBe('burned')
    expect(stageActionForStatus('deleted')).toBe('burned')
    expect(() => stageActionForStatus('unknown')).toThrow(
      'npm stage is unknown; approval stopped',
    )
  })

  it('waits for every stable package but all native packages for prereleases', () => {
    expect(releasePackagesForVersion('1.14.2')).toEqual([
      'socket',
      '@socketsecurity/cli',
      '@socketsecurity/cli-with-sentry',
    ])
    expect(releasePackagesForVersion('2.1.0-rc.2')).toEqual([
      'socket',
      '@socketsecurity/socket-cli-darwin-arm64',
      '@socketsecurity/socket-cli-linux-arm64',
      '@socketsecurity/socket-cli-linux-x64',
      '@socketsecurity/socket-cli-linux-x64-musl',
      '@socketsecurity/socket-cli-win32-arm64',
      '@socketsecurity/socket-cli-win32-x64',
    ])
  })

  it('uses the pinned pnpm for stage commands', () => {
    const { pnpm } = JSON.parse(
      readFileSync(
        new URL('../../../../.config/release-tools.json', import.meta.url),
        'utf8',
      ),
    ) as { pnpm: { version: string } }
    expect(pnpmStageInvocation('10.33.0', ['stage', 'view', id])).toEqual({
      command: 'corepack',
      args: [
        `pnpm@${pnpm.version}`,
        '--pm-on-fail=ignore',
        'stage',
        'view',
        id,
      ],
    })
    expect(pnpmStageInvocation(pnpm.version, ['stage', 'view', id])).toEqual({
      command: 'pnpm',
      args: ['stage', 'view', id],
    })
  })
})
