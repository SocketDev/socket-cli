import type { EnvDetails } from '../../../utils/package-environment.mts'

export type ListOptions = {
  prod?: boolean | undefined
  cwd?: string | undefined
  npmExecPath?: string | undefined
}

export type ManifestOverrideField =
  | 'overrides'
  | 'pnpm.overrides'
  | 'resolutions'

export type PackageManager = {
  manifestField: ManifestOverrideField
  listPackages: (
    env: EnvDetails,
    options?: ListOptions,
  ) => Promise<string | Set<string>>
  lockfileIncludes: (source: string, name: string, lockName?: string) => boolean
  listingIncludes: (source: string, name: string) => boolean
}
