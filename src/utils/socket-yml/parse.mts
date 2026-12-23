import { parse } from 'yaml'

import { normalizeV1, normalizeV2 } from './normalize.mts'
import { validateV1, validateV2 } from '../../validation/index.mts'
import { isRecord } from '../objects.mts'

import type { SocketYml } from './v2.mts'
import type { ValidationError } from 'ata-validator'

export type { SocketYml } from './v2.mts'

// Keep the public error fields and the original wording for nullable fields.
function configError({
  instancePath,
  keyword,
  message,
  params,
  schemaPath,
}: ValidationError) {
  const types = params['type']
  if (keyword === 'type' && Array.isArray(types) && types.includes('null')) {
    const type = types.find(t => t !== 'null')
    params = { type }
    message = `must be ${type}`
  }
  return { keyword, instancePath, schemaPath, params, message }
}

export function parseSocketConfig(source: string): SocketYml {
  let data: unknown
  try {
    data = parse(source)
  } catch (cause) {
    throw new Error('Error when parsing socket.yml config', { cause })
  }

  if (isRecord(data)) {
    if (!('version' in data)) {
      normalizeV1(data)
      const legacy = validateV1(data)
      if (legacy.valid) {
        const {
          enabled,
          ignore,
          issues,
          projectReportsEnabled,
          pullRequestAlertsEnabled,
        } = legacy.data
        return {
          version: 2,
          projectIgnorePaths: ignore ?? [],
          issueRules: issues ?? {},
          githubApp: {
            enabled,
            pullRequestAlertsEnabled,
            projectReportsEnabled,
          },
        }
      }
    }
    normalizeV2(data)
  }
  const result = validateV2(data)
  if (!result.valid) {
    throw Object.assign(new Error('Invalid config definition'), {
      // The interpreter can report a missing version last. Match the built CLI.
      validationErrors: result.errors
        .map(configError)
        .sort(
          (a, b) =>
            Number(b.keyword === 'required') - Number(a.keyword === 'required'),
        ),
    })
  }
  return result.data
}
