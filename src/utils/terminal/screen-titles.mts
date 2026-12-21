import { loginLabels } from './login.mts'

// Only fixed labels belong in terminal control sequences.
export const screenTitles = {
  help: 'Socket Help',
  login: loginLabels.title,
  analytics: 'Socket Analytics',
  auditLog: 'Socket Audit Log',
  threatFeed: 'Socket Threat Feed',
  images: 'Socket Optimize Images',
} as const

export type ScreenTitle = (typeof screenTitles)[keyof typeof screenTitles]
