// Shared by the terminal header and the developer previews.
export const headerLabels = {
  dot: '·',
  noOrg: 'no org',
  disabled: 'disabled',
  divider: '│',
  none: 'none',
} as const

export function overrideLabel(count: number) {
  if (count === 0) {
    return ''
  }
  return count === 1 ? 'override:' : 'overrides:'
}
