import { Ajv } from 'ajv'

import { options, paths, rules } from './schema.mts'

type LegacyConfig = {
  ignore?: string[] | null
  issues?: Record<string, boolean> | null
  enabled: boolean | null
  projectReportsEnabled: boolean | null
  pullRequestAlertsEnabled: boolean | null
}

const flag = { type: 'boolean', nullable: true, default: true }
export const ajv = new Ajv(options)
export default ajv.compile<LegacyConfig>({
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
})
