import type { DiffScanData } from './fetch-diff-scan.mts'

export function getDiffScanBlocking(
  diffScan: DiffScanData['diff_scan'],
  strictBlocking = false,
): boolean {
  const changedArtifacts = [
    ...diffScan.artifacts.added,
    ...diffScan.artifacts.updated,
    ...diffScan.artifacts.replaced,
  ]
  return (
    changedArtifacts.some(artifact =>
      artifact.alerts?.some(alert => alert.action === 'error'),
    ) ||
    (strictBlocking &&
      diffScan.artifacts.unchanged?.some(artifact =>
        artifact.alerts?.some(alert => alert.action === 'error'),
      ) === true)
  )
}

export function getDiffScanVerdict(
  diffScan: DiffScanData['diff_scan'],
  strictBlocking = false,
): {
  blocking: boolean
  incomplete: boolean
  reportUrl: string | null
} {
  return {
    blocking: getDiffScanBlocking(diffScan, strictBlocking),
    incomplete: diffScan.incomplete === true,
    reportUrl: diffScan.html_url,
  }
}
