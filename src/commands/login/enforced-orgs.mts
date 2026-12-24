import { getEnterpriseOrgs } from '../../utils/organization.mts'
import { confirm, select } from '../../utils/prompts.mts'

import type { Organizations } from '../organization/fetch-organization-list.mts'

export async function chooseEnforcedOrgs(
  organizations: Organizations,
  previousIds?: string | readonly string[],
): Promise<string[] | undefined> {
  const enterpriseOrgs = getEnterpriseOrgs(organizations)
  if (previousIds !== undefined) {
    // `config set` writes a single value. `config auto` saves slugs.
    const ids = typeof previousIds === 'string' ? [previousIds] : previousIds
    if (!Array.isArray(ids) || !ids.length) {
      return []
    }
    const previous = new Set(ids)
    return enterpriseOrgs
      .filter(org => previous.has(org.id) || previous.has(org.slug))
      .map(org => org.id)
  }
  const [first] = enterpriseOrgs
  if (!first) {
    return []
  }
  if (enterpriseOrgs.length === 1) {
    const enforce = await confirm({
      message: `Should Socket enforce ${first.name || first.slug}'s security policies system-wide?`,
      default: true,
    })
    return enforce === undefined ? undefined : enforce ? [first.id] : []
  }
  const id = await select({
    message: "Which organization's policies should Socket enforce system-wide?",
    choices: [
      ...enterpriseOrgs.map(org => ({
        name: org.name || org.slug,
        value: org.id,
      })),
      {
        name: 'None',
        value: '',
        description: 'Pick "None" if this is a personal device',
      },
    ],
  })
  return id === undefined ? undefined : id ? [id] : []
}
