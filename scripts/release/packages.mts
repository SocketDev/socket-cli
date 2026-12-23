export const nativeTargets = [
  'darwin-arm64',
  'linux-arm64',
  'linux-x64',
  'linux-x64-musl',
  'win32-arm64',
  'win32-x64',
]

// These two tags shipped before Alpine. Retries must match their original uploads.
export function nativeTargetsForVersion(version: string) {
  return version === '2.1.1-rc.1' || version === '2.1.1-rc.2'
    ? nativeTargets.filter(target => target !== 'linux-x64-musl')
    : nativeTargets
}

export function nativePackageName(target: string): string {
  if (!nativeTargets.includes(target)) {
    throw new Error(`Unsupported native target: ${target}`)
  }
  return `@socketsecurity/socket-cli-${target}`
}

export function nativeOptionalDependencies(
  version: string,
): Record<string, string> {
  return Object.fromEntries(
    nativeTargetsForVersion(version).map(target => [
      `@socketsecurity/socket-cli-${target}`,
      version,
    ]),
  )
}

export const RELEASE_PACKAGES = [
  'socket',
  '@socketsecurity/cli',
  '@socketsecurity/cli-with-sentry',
] as const

// These helpers also run in release jobs without node_modules.
export function releaseBuildTarget(version: string): 'npm' | 'sea' {
  if (/^1\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(version)) {
    return 'npm'
  }
  if (/^2\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-rc\.(?:0|[1-9]\d*)$/u.test(version)) {
    return 'sea'
  }
  throw new Error(`Expected a stable v1.x or v2.x RC version; found ${version}`)
}

export function releasePackagesForVersion(version: string): readonly string[] {
  return releaseBuildTarget(version) === 'sea'
    ? ['socket', ...Object.keys(nativeOptionalDependencies(version))]
    : RELEASE_PACKAGES
}
