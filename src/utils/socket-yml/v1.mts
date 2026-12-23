import { paths, rules } from './schema.mts'

export type LegacyConfig = {
  ignore?: string[] | null
  issues?: Record<string, boolean> | null
  enabled: boolean | null
  projectReportsEnabled: boolean | null
  pullRequestAlertsEnabled: boolean | null
}

const flag = { type: 'boolean', nullable: true }
export default {
  type: 'object',
  properties: {
    ignore: { ...paths, nullable: true },
    issues: { ...rules, nullable: true },
    beta: flag,
    enabled: flag,
    projectReportsEnabled: flag,
    pullRequestAlertsEnabled: flag,
  },
  minProperties: 1,
  additionalProperties: false,
}
