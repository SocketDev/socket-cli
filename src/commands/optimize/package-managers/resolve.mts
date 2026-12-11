import { npm } from './npm.mts'
import { bun } from './bun.mts'
import { vlt } from './vlt.mts'
import { yarnClassic } from './yarn/classic.mts'
import { yarnBerry } from './yarn/berry.mts'
import { pnpm } from './pnpm/index.mts'
import {
  BUN,
  NPM,
  PNPM,
  VLT,
  YARN_BERRY,
  YARN_CLASSIC,
} from '../../../constants.mts'

import type { Agent } from '../../../utils/package-environment.mts'
import type { PackageManager } from './types.mts'

export function resolvePackageManager(name: Agent): PackageManager {
  switch (name) {
    case BUN:
      return bun
    case VLT:
      return vlt
    case YARN_CLASSIC:
      return yarnClassic
    case YARN_BERRY:
      return yarnBerry
    case PNPM:
      return pnpm
    case NPM:
    default:
      return npm
  }
}
