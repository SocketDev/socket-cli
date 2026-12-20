import { terminalColors } from './help/palette.mts'

export type AnalyticsSeverity = 'critical' | 'high' | 'medium' | 'low'

export const analyticsPalette = {
  dark: {
    surface: '#242326',
    labels: '#bcb5b1',
    critical: terminalColors.error,
    high: '#efc384',
    medium: '#a8c4a9',
    low: '#c7cbd0',
  },
  light: {
    surface: '#242a2e',
    labels: '#b5bfc5',
    critical: '#ffaea8',
    high: '#f3cc92',
    medium: '#b1cbb4',
    low: '#ccd2d6',
  },
} as const
