// Shared by the terminal header and the developer previews.
export const headerLabels = {
  dot: '·',
  noOrg: 'no org',
  disabled: 'disabled',
  divider: '│',
  none: 'none',
} as const

// Keep the four lines and their spacing identical in the CLI and the mockups.
export function formatAsciiHeader({
  account,
  command,
  cwd,
  mark = '.',
  version,
}: {
  account: string
  command: string
  cwd: string
  mark?: '.' | '*'
  version: string
}) {
  return `   _____         _       _        /---------------
  |   __|___ ___| |_ ___| |_      | CLI: ${version}
  |__   | ${mark} |  _| '_| -_|  _|     | ${account}
  |_____|___|___|_,_|___|_|.dev   | Command: \`${command}\`, cwd: ${cwd}`
}

// Compact adds the command to the same status line used beside both logos.
export function formatHeaderStatus({
  command,
  org,
  token,
  unsetColor = text => text,
  version,
}: {
  command?: string | undefined
  org?: string | undefined
  token?: string | undefined
  unsetColor?: (text: string) => string
  version: string
}) {
  const fields = [
    version,
    org ? `org: ${org}` : unsetColor(headerLabels.noOrg),
    token ? `token ${token}` : unsetColor('no token'),
  ]
  if (command) {
    fields.unshift(command)
  }
  return fields.join(` ${unsetColor(headerLabels.dot)} `)
}

export function overrideLabel(count: number) {
  if (count === 0) {
    return ''
  }
  return count === 1 ? 'override:' : 'overrides:'
}
