import { Ajv } from 'ajv'

import { options, paths, rules } from './schema.mts'

export type SocketYml = {
  version: number
  projectIgnorePaths: string[]
  issueRules: Record<string, boolean>
  githubApp: {
    enabled?: boolean | null
    ignoreUsers?: string[] | null
    projectReportsEnabled?: boolean | null
    pullRequestAlertsEnabled?: boolean | null
    dependencyOverviewEnabled?: boolean | null
    authenticatedProjectReports?: boolean | null
  }
}

const flag = { type: 'boolean', nullable: true }
export const ajv = new Ajv({ ...options, removeAdditional: 'failing' })
export default ajv.compile<SocketYml>({
  type: 'object',
  properties: {
    version: { type: 'integer' },
    projectIgnorePaths: { ...paths, default: [] },
    issueRules: { ...rules, default: {} },
    githubApp: {
      type: 'object',
      properties: {
        enabled: flag,
        ignoreUsers: { ...paths, nullable: true },
        projectReportsEnabled: flag,
        pullRequestAlertsEnabled: flag,
        dependencyOverviewEnabled: flag,
        authenticatedProjectReports: flag,
      },
      additionalProperties: false,
      default: {},
    },
  },
  required: ['version'],
  additionalProperties: false,
})
