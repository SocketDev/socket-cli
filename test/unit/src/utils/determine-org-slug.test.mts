import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchOrganization } from '../../../../src/commands/organization/fetch-organization-list.mts'
import {
  getConfigValue,
  getConfigValueOrUndef,
  updateConfigValue,
} from '../../../../src/utils/config.mts'
import { determineOrgSlug } from '../../../../src/utils/determine-org-slug.mts'
import { select } from '../../../../src/utils/prompts.mts'

import type { Organization } from '../../../../src/commands/organization/fetch-organization-list.mts'

vi.mock('../../../../src/commands/organization/fetch-organization-list.mts')
vi.mock('../../../../src/utils/config.mts')
vi.mock('../../../../src/utils/prompts.mts')

describe('scan organization selection', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(getConfigValue).mockReturnValue({ ok: true, data: false })
    vi.mocked(updateConfigValue).mockReturnValue({ ok: true, data: undefined })
  })

  it('prefers an explicit organization and otherwise uses the saved default', async () => {
    vi.mocked(getConfigValueOrUndef).mockReturnValue('saved-org')
    await expect(determineOrgSlug('explicit', false, false)).resolves.toEqual([
      'explicit',
      'saved-org',
    ])
    await expect(determineOrgSlug('', false, false)).resolves.toEqual([
      'saved-org',
      'saved-org',
    ])
    expect(fetchOrganization).not.toHaveBeenCalled()
  })

  it.each([
    { interactive: false, dryRun: false },
    { interactive: true, dryRun: true },
  ])(
    'skips discovery with interactive=$interactive and dryRun=$dryRun',
    async ({ dryRun, interactive }) => {
      await expect(determineOrgSlug('', interactive, dryRun)).resolves.toEqual([
        '',
        undefined,
      ])
      expect(fetchOrganization).not.toHaveBeenCalled()
      expect(select).not.toHaveBeenCalled()
    },
  )

  it('leaves the organization unset when discovery fails', async () => {
    vi.mocked(fetchOrganization).mockResolvedValue({
      ok: false,
      message: 'Organization lookup failed',
    })
    await expect(determineOrgSlug('', true, false)).resolves.toEqual([
      '',
      undefined,
    ])
    expect(select).not.toHaveBeenCalled()
  })

  it('uses the selected organization even if saving it fails', async () => {
    vi.mocked(fetchOrganization).mockResolvedValue({
      ok: true,
      data: { organizations: [{ slug: 'example' } as Organization] },
    })
    vi.mocked(select)
      .mockResolvedValueOnce('example')
      .mockResolvedValueOnce('yes')
    vi.mocked(updateConfigValue).mockReturnValue({
      ok: false,
      message: 'Could not save the default organization',
    })

    await expect(determineOrgSlug('', true, false)).resolves.toEqual([
      'example',
      undefined,
    ])
    expect(updateConfigValue).toHaveBeenCalledWith('defaultOrg', 'example')
  })

  it('honors a saved preference to skip the persistence prompt', async () => {
    vi.mocked(fetchOrganization).mockResolvedValue({
      ok: true,
      data: {
        organizations: [
          { id: 'fixture', name: 'Example', plan: 'free', slug: 'example' },
        ],
      },
    })
    vi.mocked(getConfigValue).mockReturnValue({ ok: true, data: true })
    vi.mocked(select).mockResolvedValueOnce('example')

    await expect(determineOrgSlug('', true, false)).resolves.toEqual([
      'example',
      undefined,
    ])
    expect(select).toHaveBeenCalledOnce()
    expect(updateConfigValue).not.toHaveBeenCalled()
  })

  it('continues with the selected organization when saving the prompt preference fails', async () => {
    vi.mocked(fetchOrganization).mockResolvedValue({
      ok: true,
      data: {
        organizations: [
          { id: 'fixture', name: 'Example', plan: 'free', slug: 'example' },
        ],
      },
    })
    vi.mocked(select)
      .mockResolvedValueOnce('example')
      .mockResolvedValueOnce('sush')
    vi.mocked(updateConfigValue).mockReturnValue({
      ok: false,
      message: 'Cannot save preference',
    })

    await expect(determineOrgSlug('', true, false)).resolves.toEqual([
      'example',
      undefined,
    ])
    expect(updateConfigValue).toHaveBeenCalledWith(
      'skipAskToPersistDefaultOrg',
      true,
    )
  })

  it.each([
    { answer: 'yes', key: 'defaultOrg', value: 'example' },
    { answer: 'sush', key: 'skipAskToPersistDefaultOrg', value: true },
    { answer: 'no', key: undefined, value: undefined },
  ])(
    'uses the discovered organization with persistence choice $answer',
    async ({ answer, key, value }) => {
      vi.mocked(fetchOrganization).mockResolvedValue({
        ok: true,
        data: { organizations: [{ slug: 'example' } as Organization] },
      })
      vi.mocked(select)
        .mockResolvedValueOnce('example')
        .mockResolvedValueOnce(answer)

      await expect(determineOrgSlug('', true, false)).resolves.toEqual([
        'example',
        undefined,
      ])
      expect(select).toHaveBeenCalledTimes(2)
      if (key) {
        expect(updateConfigValue).toHaveBeenCalledWith(key, value)
      } else {
        expect(updateConfigValue).not.toHaveBeenCalled()
      }
    },
  )
})
