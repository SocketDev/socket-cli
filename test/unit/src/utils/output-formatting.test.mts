import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getFlagApiRequirementsOutput,
  getFlagListOutput,
  getHelpListOutput,
} from '../../../../src/utils/output-formatting.mts'
import { getRequirements } from '../../../../src/utils/requirements.mts'

vi.mock('../../../../src/utils/requirements.mts', () => ({
  getRequirements: vi.fn(),
  getRequirementsKey: vi.fn((command: string) => command.replaceAll(' ', '.')),
}))

describe('formatting command help output', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('sorts visible flags, kebab-cases names, and aligns wrapped descriptions', () => {
    const output = getFlagListOutput(
      {
        veryLongFlagName: { type: 'boolean', description: 'First line' },
        jsonOutput: {
          type: 'boolean',
          description: 'A longer description that wraps onto another line.',
        },
        hiddenFlag: { type: 'boolean', description: 'Internal', hidden: true },
      } as any,
      { indent: 2, padName: 18 },
    )

    expect(output).toContain('--json-output')
    expect(output).toContain('--very-long-flag-name')
    expect(output).not.toContain('hidden-flag')
    expect(output).toContain('A longer description')
  })

  it('formats string descriptions and returns a marker for an empty list', () => {
    expect(
      getHelpListOutput(
        { first: 'First description', second: '' },
        {
          indent: 0,
          keyPrefix: 'cmd ',
          padName: 0,
        },
      ),
    ).toContain('cmd first')
    expect(getHelpListOutput({})).toBe('(none)')
  })

  it('formats positive quota and alphabetized permissions from API requirements', () => {
    vi.mocked(getRequirements).mockReturnValue({
      api: {
        'scan.create': {
          quota: 2,
          permissions: ['write', 'read'],
        },
      },
    } as any)

    expect(getFlagApiRequirementsOutput('scan create', { indent: 2 })).toBe(
      '- Quota: 2 units\n  - Permissions: read and write',
    )
  })

  it.each([
    ['missing', undefined],
    ['zero quota', { quota: 0, permissions: [] }],
    [
      'invalid quota and permissions',
      { quota: Number.NaN, permissions: 'read' },
    ],
  ])('prints no requirements for %s', (_scenario, data) => {
    vi.mocked(getRequirements).mockReturnValue({
      api: { 'scan.create': data },
    } as any)

    expect(getFlagApiRequirementsOutput('scan create')).toBe('(none)')
  })
})
