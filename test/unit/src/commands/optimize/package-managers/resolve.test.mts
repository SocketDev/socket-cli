import { expect, it } from 'vitest'

import { resolvePackageManager } from '../../../../../../src/commands/optimize/package-managers/resolve.mts'
import {
  BUN,
  NPM,
  PNPM,
  VLT,
  YARN_BERRY,
  YARN_CLASSIC,
} from '../../../../../../src/constants.mts'

it.each([
  [BUN, 'bun.lock', '"widget":', ' widget@1', 'resolutions'],
  [NPM, 'package-lock.json', '"widget":', '"widget"', 'overrides'],
  [PNPM, 'pnpm-lock.yaml', '  widget@1:', '"widget"', 'pnpm.overrides'],
  [VLT, 'vlt-lock.json', '"widget"', '"widget"', 'overrides'],
  [YARN_BERRY, 'yarn.lock', '"widget@npm:1":', ' widget@1', 'resolutions'],
  [YARN_CLASSIC, 'yarn.lock', 'widget@^1:', ' widget@1', 'resolutions'],
] as const)(
  'uses the lockfile, listing and manifest formats for %s',
  (name, lockName, lock, listing, field) => {
    const manager = resolvePackageManager(name)
    expect(manager.lockfileIncludes(lock, 'widget', lockName)).toBe(true)
    expect(manager.lockfileIncludes(lock, 'other', lockName)).toBe(false)
    expect(manager.listingIncludes(listing, 'widget')).toBe(true)
    expect(manager.listingIncludes(listing, 'other')).toBe(false)
    expect(manager.manifestField).toBe(field)
  },
)
