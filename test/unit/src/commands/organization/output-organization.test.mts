import { stripVTControlCharacters } from 'node:util'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { outputDependencies } from '../../../../../src/commands/organization/output-dependencies.mts'
import { outputLicensePolicy } from '../../../../../src/commands/organization/output-license-policy.mts'
import { outputOrganizationList } from '../../../../../src/commands/organization/output-organization-list.mts'
import { outputQuota } from '../../../../../src/commands/organization/output-quota.mts'
import { logger } from '../../../../../src/utils/logger.mts'

import type { OutputKind } from '../../../../../src/types.mts'

let exitCode: typeof process.exitCode
const { renderTable } = vi.hoisted(() => ({
  renderTable: vi.fn(() => 'Rendered dependency rows'),
}))

vi.mock('chalk-table', () => ({ default: renderTable }))

vi.mock(import('../../../../../src/utils/sdk.mts'), async original => ({
  ...(await original()),
  getVisibleTokenPrefix: () => 'example-prefix',
}))

beforeEach(() => {
  exitCode = process.exitCode
  vi.spyOn(logger, 'log').mockReturnValue(logger)
  vi.spyOn(logger, 'info').mockReturnValue(logger)
  vi.spyOn(logger, 'fail').mockReturnValue(logger)
})

afterEach(() => {
  process.exitCode = exitCode
  vi.restoreAllMocks()
})

function outputText() {
  return stripVTControlCharacters(
    vi
      .mocked(logger.log)
      .mock.calls.map(args => args.join(' '))
      .join('\n'),
  )
}

it.each([
  ['text', /Name: Example organization, ID: example-id, Plan: free/u],
  ['markdown', /\| Example organization \| example-id \| free \|/u],
] as const)(
  'shows organization names, IDs, and plans in %s',
  async (format, row) => {
    await outputOrganizationList(
      {
        ok: true,
        data: {
          organizations: [
            {
              id: 'example-id',
              name: 'Example organization',
              plan: 'free',
              slug: 'example',
            },
          ],
        },
      },
      format,
    )
    expect(outputText()).toMatch(row)
    expect(outputText()).toContain('example-prefix')
  },
)

it('sorts license rules and displays which licenses are allowed', async () => {
  await outputLicensePolicy(
    {
      ok: true,
      data: {
        license_policy: {
          MIT: { allowed: true },
          'GPL-3.0': { allowed: false },
        },
      },
    },
    'markdown',
  )
  expect(outputText()).toMatch(/GPL-3\.0[^\n]*no[\s\S]*MIT[^\n]*yes/u)
})

it('shows pagination and passes dependency rows to the table renderer', async () => {
  const rows: Extract<
    Parameters<typeof outputDependencies>[0],
    { ok: true }
  >['data']['rows'] = [
    {
      type: 'npm',
      namespace: '@example',
      id: 'example-id',
      name: 'library',
      version: '1.2.3',
      repository: 'demo',
      branch: 'main',
      direct: true,
    },
  ]
  await outputDependencies(
    {
      ok: true,
      data: {
        end: false,
        rows,
        limit: 3,
        offset: 6,
        purlFilters: { valid: [], invalid: [] },
      },
    },
    { limit: 3, offset: 6, outputKind: 'text' },
  )
  expect(outputText()).toContain(
    '- Offset: 6\n- Limit: 3\n- Is there more data after this? yes',
  )
  expect(outputText()).toContain('Rendered dependency rows')
  expect(renderTable).toHaveBeenCalledExactlyOnceWith(
    {
      columns: [
        'type',
        'namespace',
        'name',
        'version',
        'repository',
        'branch',
        'direct',
      ].map(field => expect.objectContaining({ field })),
    },
    rows,
  )
})

it.each(['text', 'markdown'] as const)(
  'reports quota remaining in %s',
  async format => {
    await outputQuota(
      { ok: true, data: { quota: 7, maxQuota: 10, nextWindowRefresh: null } },
      format,
    )
    expect(outputText()).toContain('Quota left on the current API token: 7')
    if (format === 'markdown') {
      expect(outputText()).toContain('# Quota')
    }
  },
)

const failed = { ok: false, code: 4, message: 'Request failed' } as const
it.each([
  ['organizations', (kind: OutputKind) => outputOrganizationList(failed, kind)],
  ['licenses', (kind: OutputKind) => outputLicensePolicy(failed, kind)],
  [
    'dependencies',
    (kind: OutputKind) =>
      outputDependencies(failed, { limit: 3, offset: 6, outputKind: kind }),
  ],
  ['quota', (kind: OutputKind) => outputQuota(failed, kind)],
] as const)(
  'reports %s failures and preserves the API exit code',
  async (_, output) => {
    await output('text')
    expect(logger.fail).toHaveBeenCalledWith(
      expect.stringContaining(failed.message),
    )
    expect(process.exitCode).toBe(4)
    process.exitCode = 0
    await output('json')
    expect(JSON.parse(outputText())).toEqual(failed)
    expect(process.exitCode).toBe(4)
  },
)
