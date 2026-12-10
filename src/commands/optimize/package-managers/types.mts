import type { EnvDetails } from '../../../utils/package-environment.mts'

export type ListOptions = {
  prod?: boolean | undefined
  cwd?: string | undefined
  npmExecPath?: string | undefined
}

export type PackageManager = {
  listPackages: (
    env: EnvDetails,
    options?: ListOptions,
  ) => Promise<string | Set<string>>
  lockfileIncludes: (source: string, name: string, lockName?: string) => boolean
  listingIncludes: (source: string, name: string) => boolean
}
