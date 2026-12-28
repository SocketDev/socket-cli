// These managers cannot use Wrapper Mode on any platform.
export const unsupportedWrappers = new Map([
  ['mvn', 'Maven requires a proxy setting in its config file.'],
  ['gradle', 'Gradle requires a proxy setting in its config file.'],
  ['poetry', 'For Python installs, use socket pip or socket uv.'],
])

export const additionalFirewallTools = [
  'pip',
  'uv',
  'cargo',
  'go',
  'gem',
  'bundle',
  'bundler',
  'nuget',
  ...unsupportedWrappers.keys(),
]

export const firewallInstallHelp =
  'Install Socket Firewall (sfw) and put it on PATH.'

// The spawn helper records the executable on launch errors.
export function isMissingFirewall(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'ENOENT' &&
    'cmd' in error &&
    error.cmd === 'sfw'
  )
}

export function firewallToken(env: NodeJS.ProcessEnv) {
  // Match SFW's token aliases. Never export saved login secrets to install scripts.
  const keys = [
    'SOCKET_API_TOKEN',
    'SOCKET_API_KEY',
    'SOCKET_CLI_API_TOKEN',
    'SOCKET_CLI_API_KEY',
    'SOCKET_SECURITY_API_TOKEN',
    'SOCKET_SECURITY_API_KEY',
  ]
  for (const key of keys) {
    const token = env[key]
    if (token?.trim()) {
      return token
    }
  }
  return undefined
}
