import { parse } from 'yaml'

import validateV1 from './v1.mts'
import validateV2 from './v2.mts'

import type { SocketYml } from './v2.mts'

export type { SocketYml } from './v2.mts'

export function parseSocketConfig(source: string): SocketYml {
  let data: unknown
  try {
    data = parse(source)
  } catch (cause) {
    throw new Error('Error when parsing socket.yml config', { cause })
  }

  // Versionless files use the original flat format. Keep explicit false
  // values when moving the legacy flags under githubApp.
  if (
    data &&
    typeof data === 'object' &&
    !('version' in data) &&
    validateV1(data)
  ) {
    const { enabled, projectReportsEnabled, pullRequestAlertsEnabled } = data
    return {
      version: 2,
      projectIgnorePaths: data.ignore ?? [],
      issueRules: data.issues ?? {},
      githubApp: { enabled, pullRequestAlertsEnabled, projectReportsEnabled },
    }
  }
  if (!validateV2(data)) {
    throw Object.assign(new Error('Invalid config definition'), {
      validationErrors: validateV2.errors ?? [],
    })
  }
  return data
}
