import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  readPinnedVersion,
  SNAPSHOT_DEPENDENCIES as snapshotDependencies,
  swapVersionInSnapshot,
} from '../../../../../scripts/refresh/snapshots/dependencies.mts'
import { parseSwapArgs } from '../../../../../scripts/refresh/snapshots/swap-version.mts'

describe('version snapshots', () => {
  it.each([
    ['Coana', snapshotDependencies.coana, snapshotDependencies.coana.snapshots],
    [
      'Socket Patch',
      snapshotDependencies.patch,
      snapshotDependencies.patch.versionSnapshots,
    ],
  ] as const)(
    'round-trips the checked-in %s version text',
    async (_name, dependency, snapshots) => {
      const pinned = await readPinnedVersion(dependency)
      await Promise.all(
        snapshots.map(async snapshot => {
          const contents = await readFile(
            path.join(process.cwd(), snapshot),
            'utf8',
          )
          const moved = swapVersionInSnapshot(contents, pinned, '99.99.999')
          expect(moved).toHaveLength(contents.length)
          expect(moved).not.toContain(pinned)
          expect(swapVersionInSnapshot(moved, '99.99.999', pinned)).toBe(
            contents,
          )
        }),
      )
    },
  )
})

describe('parseSwapArgs', () => {
  it('reads --dep and --from', () => {
    expect(parseSwapArgs(['--dep', 'coana', '--from', '15.15.0'])).toEqual({
      dependencyName: 'coana',
      from: '15.15.0',
    })
  })

  it('needs both flags', () => {
    expect(() => parseSwapArgs(['--dep', 'coana'])).toThrow('Pass both')
    expect(() => parseSwapArgs(['--to', '1.0.0'])).toThrow(
      "Unknown option '--to'",
    )
  })
})
