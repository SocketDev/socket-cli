import { readFile, readdir } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { TERMINAL_SNAPSHOTS_DIR } from '../../../../../scripts/paths/terminal-tests.mts'
import {
  SNAPSHOT_DEPENDENCIES,
  findStaleSnapshotDependencies,
  snapshotContainsVersion,
  snapshotDependencyUpdateHint,
  swapVersionInSnapshot,
} from '../../../../../scripts/refresh/snapshots/dependencies.mts'

describe('swapVersionInSnapshot', () => {
  it('preserves the row width when the version grows or shrinks', () => {
    const row = '<tspan>Default: 15.15.0.        </tspan>'

    expect(swapVersionInSnapshot(row, '15.15.0', '15.15.10')).toBe(
      '<tspan>Default: 15.15.10.       </tspan>',
    )
    expect(swapVersionInSnapshot(row, '15.15.0', '9.0.0')).toBe(
      '<tspan>Default: 9.0.0.          </tspan>',
    )
  })

  it('matches complete versions and rejects suffixes', () => {
    expect(snapshotContainsVersion('Default: 15.15.0. ', '15.15.0')).toBe(true)
    expect(snapshotContainsVersion('Default: 15.15.0-rc.1 ', '15.15.0')).toBe(
      false,
    )
    expect(
      snapshotContainsVersion('Default: 15.15.0+build.1 ', '15.15.0'),
    ).toBe(false)
    expect(snapshotContainsVersion('Default: 15.15.0.1 ', '15.15.0')).toBe(
      false,
    )
    expect(() =>
      swapVersionInSnapshot('Default: 15.15.0-rc.1 ', '15.15.0', '15.16.0'),
    ).toThrow('does not mention 15.15.0')
  })

  it('accepts files already updated by an earlier partial write', () => {
    const row = 'Default: 15.15.10.       '

    expect(swapVersionInSnapshot(row, '15.15.0', '15.15.10')).toBe(row)
  })

  it('fails when the new version does not fit or the old version is absent', () => {
    expect(() =>
      swapVersionInSnapshot('Default: 1.0.0.</tspan>', '1.0.0', '10.0.0'),
    ).toThrow('No room in the row')
    expect(() =>
      swapVersionInSnapshot('Default: 2.0.0 ', '1.0.0', '3.0.0'),
    ).toThrow('does not mention 1.0.0')
  })
})

describe('snapshot dependency hints', () => {
  it('tracks every native help snapshot that shows the Coana pin', async () => {
    const help = (await readdir(TERMINAL_SNAPSHOTS_DIR))
      .filter(file => /^cli\.native\.socket-help.*\.svg$/u.test(file))
      .map(file => `${TERMINAL_SNAPSHOTS_DIR}/${file}`)
    const coana = SNAPSHOT_DEPENDENCIES.coana
    const contents = await Promise.all(help.map(file => readFile(file, 'utf8')))
    const tracked = help.filter((_file, index) =>
      contents[index]?.includes(coana.packageName),
    )
    expect([...coana.snapshots].sort()).toEqual(tracked.sort())
  })

  it('tracks every bundled Socket Patch help and version snapshot', async () => {
    const tracked = (await readdir(TERMINAL_SNAPSHOTS_DIR))
      .filter(file => /^cli\.native\.socket-patch-.*\.svg$/u.test(file))
      .map(file => `${TERMINAL_SNAPSHOTS_DIR}/${file}`)
    expect([...SNAPSHOT_DEPENDENCIES.patch.snapshots].sort()).toEqual(
      tracked.sort(),
    )
  })

  it('matches pinned Coana and socket-patch versions in their snapshots', async () => {
    await expect(findStaleSnapshotDependencies()).resolves.toEqual([])
  })

  it('lists stale files and the focused refresh command', () => {
    expect(
      snapshotDependencyUpdateHint([
        {
          dependencyName: 'coana',
          packageName: '@coana-tech/cli',
          version: '15.15.0',
          snapshots: ['test/snapshots/termless/cli.native.socket-help-fix.svg'],
        },
      ]),
    ).toBe(
      'These screens do not match @coana-tech/cli@15.15.0.\n' +
        '  - test/snapshots/termless/cli.native.socket-help-fix.svg\n' +
        'Run pnpm snapshots:refresh:dep coana',
    )
  })
})
