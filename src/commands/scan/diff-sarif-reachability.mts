import { promises as fs } from 'node:fs'

import { selectReachabilityInstances } from './reach-sarif.mts'
import { DOT_SOCKET_DOT_FACTS_JSON } from '../../constants.mts'
import { InputError } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import { normalizePurl } from '../../utils/purl.mts'

import type { PythonCompatibleAlert } from './python-diff-json.mts'

type ReachAlert = Pick<PythonCompatibleAlert, 'purl' | 'props' | 'error'>

function advisoryIds(...values: unknown[]) {
  return values
    .flat()
    .filter((value): value is string => typeof value === 'string')
    .map(value => value.trim().toUpperCase())
    .filter(Boolean)
}

export async function loadDiffSarifReachability(filename: string | undefined) {
  const file = filename ?? DOT_SOCKET_DOT_FACTS_JSON
  let contents: string
  try {
    contents = await fs.readFile(file, 'utf8')
  } catch (error) {
    if (
      filename === undefined &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      logger.warn(`No ${file} found. Showing blocking findings in SARIF.`)
      return (alert: ReachAlert) => alert.error
    }
    throw new InputError(
      `Could not read reachability facts from ${file}. Check the file path.`,
    )
  }

  try {
    return createReachabilityFilter(JSON.parse(contents))
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof InputError)) {
      throw error
    }
    const reason =
      error instanceof InputError
        ? error.message
        : 'The file is not valid JSON.'
    throw new InputError(
      `Could not use reachability facts from ${file}. ${reason}`,
    )
  }
}

export function createReachabilityFilter(data: unknown) {
  const reachable = new Map<string, Set<string>>()
  for (const item of selectReachabilityInstances(data, 'reachable')) {
    const key = item.purl.split(/[?#]/, 1)[0]!
    const ids = reachable.get(key) ?? new Set<string>()
    for (const id of advisoryIds(
      item.ghsaId,
      item.cveId,
      item.advisoryAliases,
    )) {
      ids.add(id)
    }
    reachable.set(key, ids)
  }
  return (alert: ReachAlert) => {
    if (!alert.purl) {
      return false
    }
    const purl = normalizePurl(alert.purl)
    const ids = reachable.get(purl.split(/[?#]/, 1)[0]!)
    if (!ids) {
      return false
    }
    return advisoryIds(
      alert.props['ghsaId'],
      alert.props['ghsa_id'],
      alert.props['cveId'],
      alert.props['cve_id'],
      alert.props['cve'],
    ).some(id => ids.has(id))
  }
}
