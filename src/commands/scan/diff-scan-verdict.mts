import { reportUrl } from './report-url.mts'
import { isRecord } from '../../utils/objects.mts'

import type { DiffScanData } from './fetch-diff-scan.mts'

type DiffScan = DiffScanData['diff_scan']

function isAlertList(value: unknown): boolean {
  return value == null || (Array.isArray(value) && value.every(isRecord))
}

function isArtifactBucket(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      artifact =>
        isRecord(artifact) &&
        isAlertList(artifact['alerts']) &&
        isAlertList(artifact['existingAlerts']),
    )
  )
}

export function getMissingDiffFields(
  diff: DiffScan | undefined,
  responseIncomplete = false,
): string[] {
  const artifacts = diff?.artifacts
  const groups = [
    'added',
    'updated',
    'removed',
    'replaced',
    'unchanged',
  ] as const
  const incompleteFields = [
    ...(diff?.source === 'legacy' || (typeof diff?.id === 'string' && diff.id)
      ? []
      : ['diff_scan.id']),
    ...(typeof diff?.before_full_scan?.id === 'string' &&
    diff.before_full_scan.id
      ? []
      : ['diff_scan.before_full_scan.id']),
    ...(typeof diff?.after_full_scan?.id === 'string' && diff.after_full_scan.id
      ? []
      : ['diff_scan.after_full_scan.id']),
    ...groups.flatMap(group =>
      isArtifactBucket(artifacts?.[group])
        ? []
        : [`diff_scan.artifacts.${group}`],
    ),
    ...(responseIncomplete ? ['incomplete'] : []),
    ...(diff?.incomplete === true ? ['diff_scan.incomplete'] : []),
  ]
  if (!diff || !artifacts) {
    incompleteFields.push('diff_scan')
  }
  return incompleteFields
}

export function getDiffScanBlocking(
  diffScan: DiffScanData['diff_scan'],
  strictBlocking = false,
): boolean {
  const changedArtifacts = [
    ...diffScan.artifacts.added,
    ...diffScan.artifacts.updated,
  ]
  return (
    changedArtifacts.some(artifact =>
      artifact.alerts?.some(alert => alert.action === 'error'),
    ) ||
    (strictBlocking &&
      (changedArtifacts.some(artifact =>
        artifact.existingAlerts?.some(alert => alert.action === 'error'),
      ) ||
        diffScan.artifacts.unchanged?.some(artifact =>
          artifact.alerts?.some(alert => alert.action === 'error'),
        ) === true))
  )
}

export function getDiffScanVerdict(
  diffScan: DiffScan | undefined,
  strictBlocking = false,
  responseIncomplete = false,
): {
  blocking: boolean
  incomplete: boolean
  reportUrl: string | null
} {
  const incomplete =
    getMissingDiffFields(diffScan, responseIncomplete).length > 0
  return {
    blocking:
      !!diffScan &&
      !incomplete &&
      getDiffScanBlocking(diffScan, strictBlocking),
    incomplete,
    reportUrl: reportUrl(diffScan?.html_url),
  }
}
