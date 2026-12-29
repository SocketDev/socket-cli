// Keep the npm prompt, native screen and offline preview in sync.
export const loginChoices = [
  {
    value: 'read',
    label: 'Read alerts, packages, and threats',
    commands: ['socket package score', 'socket threat-feed'],
  },
  {
    value: 'scan',
    label: 'Upload and compare scans',
    commands: ['socket scan create', 'socket scan diff', 'socket ci'],
  },
] as const

export type LoginAccess = (typeof loginChoices)[number]['value']

export const loginLabels = {
  title: 'Sign in to Socket',
  question: 'Access level?',
  open: 'Continue in browser',
  waiting: 'Waiting for approval…',
  keepOpen: 'Keep this terminal open.',
  cancel: 'Cancel',
  canceled: 'Sign-in canceled.',
  success: 'Signed in to ',
  read: ' (read).',
} as const

// Odd entries are commands. Each renderer applies its own emphasis.
export function loginHint(access: LoginAccess) {
  if (access === 'read') {
    return ['Change privileges. Run ', 'socket login', ' again.']
  }
  const [create, diff, ci] = loginChoices[1].commands
  return ['Run ', create, ', ', diff, ', or ', ci, ' in a repo you can scan.']
}
