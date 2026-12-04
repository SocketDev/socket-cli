import type { SocketArtifact } from '../../../utils/alert/artifact.mts'
import type { PythonDiffJson } from '../python-diff-json.mts'

export type NotificationFinding = {
  packageName: string
  ecosystem: string
  version: string
  alertType: string
  severity: string
  action: string
  url?: string | undefined
  advisoryId?: string | undefined
  purl?: string | undefined
  introducedBy?: Array<[string, string]> | undefined
  manifests?: string | undefined
}

export type NotificationReport = {
  kind: 'diff' | 'scan'
  scanId?: string | undefined
  diffScanId?: string | undefined
  repository?: string | undefined
  branch?: string | undefined
  scanUrl?: string | undefined
  decision: 'pass' | 'fail' | 'unknown' | 'not-evaluated'
  summary: string
  findings: NotificationFinding[]
}

export type NotificationMetadata = {
  repository?: string | undefined
  branch?: string | undefined
}

export type NotificationContext = NotificationMetadata & {
  decision: NotificationReport['decision']
}

function advisoryId(props: Record<string, unknown>): string | undefined {
  for (const value of [props['ghsaId'], props['cveId']]) {
    const ids = (Array.isArray(value) ? value : [value]).filter(
      (id): id is string => typeof id === 'string' && Boolean(id.trim()),
    )
    if (ids.length) {
      return ids.join(', ')
    }
  }
  return undefined
}

function findingsFromArtifacts(
  artifacts: SocketArtifact[],
): NotificationFinding[] {
  const findings: NotificationFinding[] = []
  for (const artifact of artifacts) {
    for (const alert of artifact.alerts ?? []) {
      const props = alert.props ?? {}
      findings.push({
        packageName: artifact.name ?? 'unknown',
        ecosystem: artifact.type ?? 'unknown',
        version: artifact.version ?? 'unknown',
        alertType: alert.type ?? 'unknown',
        severity: alert.severity ?? 'unknown',
        action: alert.action ?? 'unknown',
        url: typeof props['url'] === 'string' ? props['url'] : undefined,
        advisoryId: advisoryId(props),
      })
    }
  }
  return findings
}

export function summarize(findings: NotificationFinding[]): string {
  const blocking = findings.filter(finding => finding.action === 'error').length
  const warning = findings.filter(finding => finding.action === 'warn').length
  return `${findings.length} finding${findings.length === 1 ? '' : 's'} (${blocking} blocking, ${warning} warning)`
}

export function createScanNotificationReport(
  scan: SocketArtifact[],
  context: NotificationContext & {
    scanId?: string | undefined
    scanUrl?: string | undefined
  },
): NotificationReport {
  const findings = findingsFromArtifacts(scan)
  return {
    kind: 'scan',
    scanId: context.scanId,
    repository: context.repository,
    branch: context.branch,
    scanUrl: context.scanUrl,
    decision: context.decision,
    summary: summarize(findings),
    findings,
  }
}

export function createDiffNotificationReport(
  result: PythonDiffJson,
  context: NotificationContext,
): NotificationReport {
  const findings: NotificationFinding[] = result.new_alerts.map(alert => ({
    packageName: alert.pkg_name ?? 'unknown',
    ecosystem: alert.pkg_type ?? 'unknown',
    version: alert.pkg_version ?? 'unknown',
    alertType: alert.type,
    severity: alert.severity ?? 'unknown',
    action: alert.action ?? 'unknown',
    url: alert.url ?? undefined,
    advisoryId: advisoryId(alert.props),
    purl: alert.purl ?? undefined,
    introducedBy: alert.introduced_by,
    manifests: alert.manifests,
  }))
  return {
    kind: 'diff',
    scanId: result.head_scan_id ?? undefined,
    diffScanId: result.diff_scan_id ?? undefined,
    repository: result.repo ?? context.repository,
    branch: result.branch ?? context.branch,
    scanUrl: result.diff_url ?? result.report_url ?? undefined,
    decision: result.decision,
    summary: summarize(findings),
    findings,
  }
}
