// Each command lists the sections we compare with the built CLI. Keep design
// experiments and browser controls out of the list of shipped features.
export type Sections = {
  matched: readonly [string, ...string[]]
  proposed?: readonly string[]
  previewOnly?: readonly string[]
}

const reports = {
  v1: { matched: ['header', 'captured report'] },
  v2: {
    matched: [
      'header',
      'columns',
      'sort',
      'fit',
      'selected row',
      'details',
      'footer',
    ],
    previewOnly: [
      'saved widths',
      'saved sort order',
      'split pane',
      'horizontal scrolling',
    ],
  },
} as const

export const previewSections = {
  'socket --help': {
    v1: { matched: ['header', 'printed help'] },
    v2: { matched: ['header', 'categories', 'commands', 'flags', 'footer'] },
  },
  'socket analytics': {
    v1: { matched: ['header', 'captured report'] },
    v2: { matched: ['header', 'charts', 'zoom', 'alert types', 'footer'] },
  },
  'socket audit-log': reports,
  'socket login': {
    v1: { matched: ['question', 'choices', 'command hints'] },
    v2: {
      matched: ['question', 'choices', 'action', 'command hints', 'footer'],
      previewOnly: ['simulated approval'],
    },
  },
  'socket scan setup': {
    v1: { matched: ['intro', 'question', 'choices', 'defaults'] },
    v2: {
      matched: ['question', 'choices', 'action', 'footer', 'defaults'],
      proposed: [
        'short follow-up questions',
        'step count',
        'two-option defaults',
        'JSON review pane',
        'back button',
      ],
    },
  },
  'socket threat-feed': reports,
} as const satisfies Record<string, Record<'v1' | 'v2', Sections>>

export function sectionsForPreview(
  command: string,
): Record<'v1' | 'v2', Sections> {
  if (!Object.hasOwn(previewSections, command)) {
    throw new Error('Declare the v1 and v2 sections for ' + command)
  }
  return previewSections[command as keyof typeof previewSections]
}
