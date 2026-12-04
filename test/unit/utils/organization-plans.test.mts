import { describe, expect, it } from 'vitest'

import {
  getEnterpriseOrgs,
  getOrgSlugs,
  hasEnterpriseOrgPlan,
} from '../../../src/utils/organization.mts'

import type { Organizations } from '../../../src/commands/organization/fetch-organization-list.mts'

describe('organization plan selection', () => {
  const organizations = [
    { slug: 'starter-team', plan: 'starter' },
    { slug: 'enterprise-team', plan: 'enterprise' },
    { slug: 'enterprise-plus-team', plan: 'enterprise-plus' },
  ] as Organizations

  it('selects enterprise organizations without changing their order', () => {
    expect(getEnterpriseOrgs(organizations).map(org => org.slug)).toEqual([
      'enterprise-team',
      'enterprise-plus-team',
    ])
  })

  it('returns organization slugs in API order', () => {
    expect(getOrgSlugs(organizations)).toEqual([
      'starter-team',
      'enterprise-team',
      'enterprise-plus-team',
    ])
  })

  it('reports no enterprise plan when every organization is on a standard plan', () => {
    expect(
      hasEnterpriseOrgPlan([
        { slug: 'starter-team', plan: 'starter' },
      ] as Organizations),
    ).toBe(false)
  })
})
