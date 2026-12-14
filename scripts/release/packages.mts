export const nativeTargets = [
  'darwin-arm64',
  'linux-arm64',
  'linux-x64',
  'win32-arm64',
  'win32-x64',
]

export function nativePackageName(platform: string, arch: string): string {
  const target = `${platform}-${arch}`
  if (!nativeTargets.includes(target)) {
    throw new Error(`Unsupported native target: ${target}`)
  }
  return `@socketsecurity/socket-cli-${target}`
}

export function nativeOptionalDependencies(
  version: string,
): Record<string, string> {
  return Object.fromEntries(
    nativeTargets.map(target => [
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
