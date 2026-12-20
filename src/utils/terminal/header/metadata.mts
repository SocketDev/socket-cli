// Shared by the terminal header and the developer previews.
export const headerLabels = {
  dot: '·',
  noOrg: 'no org',
  disabled: 'disabled',
  divider: '│',
  none: 'none',
} as const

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
