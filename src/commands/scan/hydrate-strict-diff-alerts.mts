import { getMissingDiffFields } from './diff-scan-verdict.mts'
import { fetchScanData } from './fetch-report-data.mts'
import { logger } from '../../utils/logger.mts'

import type {
  DiffAlert,
  DiffArtifact,
  DiffScanData,
} from './fetch-diff-scan.mts'
import type { CResult } from '../../types.mts'
import type {
  SocketArtifact,
  SocketArtifactAlert,
} from '../../utils/alert/artifact.mts'

type PackageName = Pick<DiffArtifact, 'type' | 'namespace' | 'name'>

const actionRanks = new Map([
  ['error', 4],
  ['warn', 3],
  ['monitor', 2],
  ['ignore', 1],
])

function packageNameKey({ name, namespace, type }: PackageName): string {
  return JSON.stringify([
    type?.toLowerCase() ?? '',
    namespace?.replace(/^\/+|\/+$/gu, '') ?? '',
    name ?? '',
  ])
}

function packageVersionKey(
  artifact: PackageName & Pick<DiffArtifact, 'version'>,
): string {
  return JSON.stringify([packageNameKey(artifact), artifact.version ?? ''])
}

export function getDiffFindingKey(
  alert: Pick<DiffAlert | SocketArtifactAlert, 'key' | 'props' | 'type'>,
): string {
  const advisory = [alert.props?.['ghsaId'], alert.props?.['cveId']].find(
    value => typeof value === 'string' && value.trim(),
  )
  return JSON.stringify([
    alert.type,
    typeof advisory === 'string' ? advisory.trim().toLowerCase() : alert.key,
  ])
}

function actionRank(action: string | undefined): number {
  return actionRanks.get(action ?? '') ?? 0
}

function mergeFinding(preferred: DiffAlert, current: DiffAlert): DiffAlert {
  const effective =
    actionRank(current.action) > actionRank(preferred.action)
      ? current
      : preferred
  const afterIgnore =
    actionRank(current.actionAfterPullRequestIgnore) >
    actionRank(preferred.actionAfterPullRequestIgnore)
      ? current.actionAfterPullRequestIgnore
      : preferred.actionAfterPullRequestIgnore
  const merged = {
    ...current,
    ...preferred,
    ...(effective.action ? { action: effective.action } : {}),
    ...(effective.actionSource ? { actionSource: effective.actionSource } : {}),
    ...(afterIgnore ? { actionAfterPullRequestIgnore: afterIgnore } : {}),
  }
  if (!effective.actionSource) {
    delete merged.actionSource
  }
  return merged
}

function mergeCurrentAlerts(
  artifact: DiffArtifact,
  current: DiffAlert[],
): DiffArtifact {
  const existing = new Map<string, DiffAlert>()
  for (const alert of current) {
    const key = getDiffFindingKey(alert)
    const previous = existing.get(key)
    existing.set(key, previous ? mergeFinding(previous, alert) : alert)
  }
  const alerts = artifact.alerts?.map(alert => {
    const key = getDiffFindingKey(alert)
    const match = existing.get(key)
    if (!match) {
      return alert
    }
    existing.delete(key)
    return mergeFinding(alert, match)
  })
  return {
    ...artifact,
    ...(alerts ? { alerts } : {}),
    ...(existing.size ? { existingAlerts: [...existing.values()] } : {}),
  }
}

export async function hydrateStrictDiffAlerts(
  result: CResult<DiffScanData>,
  orgSlug: string,
): Promise<CResult<DiffScanData>> {
  if (!result.ok) {
    return result
  }
  const diff = result.data.diff_scan
  if (getMissingDiffFields(diff, result.data.incomplete).length) {
    return result
  }

  const { added, removed, replaced, updated } = diff.artifacts
  const unchanged = diff.artifacts.unchanged ?? []
  const beforeNames = new Set(
    [...removed, ...replaced, ...unchanged].map(packageNameKey),
  )
  const existingAdded = new Set(
    added.filter(artifact => beforeNames.has(packageNameKey(artifact))),
  )
  if (
    existingAdded.size === 0 &&
    updated.length === 0 &&
    unchanged.every(artifact => artifact.alerts?.length)
  ) {
    return result
  }

  const scanId = diff.after_full_scan.id
  const head = await fetchScanData(orgSlug, scanId)
  if (!head.ok) {
    logger.error(
      `Could not load current alerts for strict blocking: ${head.message}`,
    )
    return {
      ...result,
      data: { ...result.data, diff_scan: { ...diff, incomplete: true } },
    }
  }

  const byId = new Map<string, SocketArtifact>()
  const byVersion = new Map<string, SocketArtifact>()
  for (const artifact of head.data.scan) {
    if (artifact?.id) {
      byId.set(artifact.id, artifact)
    }
    if (artifact?.type && artifact.name && artifact.version) {
      byVersion.set(packageVersionKey(artifact), artifact)
    }
  }

  let unmatched = 0
  const match = (artifact: DiffArtifact) => {
    const current =
      (artifact.id ? byId.get(artifact.id) : undefined) ??
      byVersion.get(packageVersionKey(artifact))
    if (
      !current ||
      (current.alerts != null && !Array.isArray(current.alerts))
    ) {
      unmatched += 1
      return []
    }
    return (current.alerts ?? []).map(({ action, props, ...alert }) => ({
      ...alert,
      ...(action === undefined ? {} : { action }),
      ...(props === undefined ? {} : { props }),
    }))
  }

  const artifacts = {
    ...diff.artifacts,
    added: added.map(artifact =>
      existingAdded.has(artifact)
        ? mergeCurrentAlerts(artifact, match(artifact))
        : artifact,
    ),
    updated: updated.map(artifact =>
      mergeCurrentAlerts(artifact, match(artifact)),
    ),
    unchanged: unchanged.map(artifact =>
      artifact.alerts?.length
        ? artifact
        : { ...artifact, alerts: match(artifact) },
    ),
  }
  if (unmatched) {
    logger.error(
      `Strict blocking could not evaluate ${unmatched} current package(s) with missing data in the head scan.`,
    )
  }
  return {
    ...result,
    data: {
      ...result.data,
      diff_scan: {
        ...diff,
        artifacts,
        ...(unmatched ? { incomplete: true } : {}),
      },
    },
  }
}
