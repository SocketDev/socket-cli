import { createPurlObject } from '../../../utils/purl.mts'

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
  svdId?: string | undefined
  purl?: string | undefined
  introducedBy?: Array<[string, string]> | undefined
  manifests?: string | undefined
  reachability?:
    | 'reachable'
    | 'potentially reachable'
    | 'unreachable'
    | 'unclassified'
    | undefined
  reachabilityTrace?: string | undefined
  originalSeverity?: string | undefined
}

export type NotificationReport = {
  kind: 'diff' | 'scan'
  scanId?: string | undefined
  diffScanId?: string | undefined
  repository?: string | undefined
  branch?: string | undefined
  pullRequest?: number | undefined
  commitSha?: string | undefined
  scanUrl?: string | undefined
  decision: 'pass' | 'fail' | 'unknown' | 'not-evaluated'
  reachabilityEnabled?: boolean | undefined
  summary: string
  reachabilitySummary?: string | undefined
  findings: NotificationFinding[]
  reachabilityFindings?: NotificationFinding[] | undefined
}

export type NotificationMetadata = {
  repository?: string | undefined
  branch?: string | undefined
  pullRequest?: number | undefined
  commitSha?: string | undefined
  reachabilityEnabled?: boolean | undefined
  reachabilityFacts?: unknown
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

function svdIdOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function findingsFromArtifacts(
  artifacts: SocketArtifact[],
): NotificationFinding[] {
  const findings: NotificationFinding[] = []
  for (const artifact of artifacts) {
    for (const alert of artifact.alerts ?? []) {
      const props = alert.props ?? {}
      const packagePurl = createPurlObject({
        type: artifact.type,
        namespace: artifact.namespace,
        name: artifact.name,
        version: artifact.version,
        throws: false,
      })?.toString()
      findings.push({
        packageName: artifact.name ?? 'unknown',
        ecosystem: artifact.type ?? 'unknown',
        version: artifact.version ?? 'unknown',
        alertType: alert.type ?? 'unknown',
        severity: alert.severity ?? 'unknown',
        action: alert.action ?? 'unknown',
        purl: typeof props['purl'] === 'string' ? props['purl'] : packagePurl,
        url: typeof props['url'] === 'string' ? props['url'] : undefined,
        advisoryId: advisoryId(props),
        svdId: svdIdOf(props['svdId']),
      })
    }
  }
  return findings
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function normalizePurl(value: string): string {
  return value.trim().toLowerCase().replace(/^pkg:/, '').replaceAll('%40', '@')
}

function normalizedAdvisory(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim()
    ? value.trim().toUpperCase()
    : undefined
}

function componentPurl(component: Record<string, unknown>): string | undefined {
  const type =
    typeof component['type'] === 'string' ? component['type'] : undefined
  const name =
    typeof component['name'] === 'string'
      ? component['name']
      : typeof component['id'] === 'string'
        ? component['id']
        : undefined
  if (!type || !name) {
    return undefined
  }
  const namespace =
    typeof component['namespace'] === 'string'
      ? component['namespace'].replaceAll('@', '%40')
      : ''
  const version =
    typeof component['version'] === 'string' ? component['version'] : ''
  return `pkg:${type}/${namespace ? `${namespace}/` : ''}${name}${version ? `@${version}` : ''}`
}

function reachabilityState(
  value: unknown,
  undeterminable: boolean,
): NonNullable<NotificationFinding['reachability']> {
  if (undeterminable) {
    return 'potentially reachable'
  }
  if (typeof value !== 'string') {
    return 'unclassified'
  }
  switch (
    value.trim().toLowerCase().replaceAll('-', '_').replaceAll(' ', '_')
  ) {
    case 'reachable':
      return 'reachable'
    case 'unreachable':
      return 'unreachable'
    case 'unknown':
    case 'error':
    case 'maybe_reachable':
    case 'potentially_reachable':
      return 'potentially reachable'
    default:
      return 'unclassified'
  }
}

function factsSeverity(
  value: unknown,
  state: NotificationFinding['reachability'],
): string {
  if (state === 'reachable') {
    return 'critical'
  }
  if (state === 'potentially reachable') {
    return 'high'
  }
  if (state === 'unreachable') {
    return 'low'
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value >= 9) {
      return 'critical'
    }
    if (value >= 7) {
      return 'high'
    }
    if (value >= 4) {
      return 'medium'
    }
    return 'low'
  }
  if (typeof value === 'string') {
    const severity = value.trim().toLowerCase()
    if (severity === 'middle') {
      return 'medium'
    }
    return ['critical', 'high', 'medium', 'low'].includes(severity)
      ? severity
      : 'unknown'
  }
  return 'unknown'
}

function reachabilityTrace(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value.slice(0, 500) || undefined
  }
  if (!Array.isArray(value)) {
    return undefined
  }
  const lines: string[] = []
  for (const group of value) {
    if (!Array.isArray(group)) {
      continue
    }
    for (const [index, rawFrame] of group.entries()) {
      const frame = asRecord(rawFrame)
      if (!frame) {
        continue
      }
      const source = asRecord(frame['sourceLocation'])
      const start = asRecord(source?.['start'])
      const file =
        typeof source?.['filename'] === 'string' ? source['filename'] : ''
      const pkg = typeof frame['package'] === 'string' ? frame['package'] : ''
      const line =
        typeof start?.['line'] === 'number' ? start['line'] : undefined
      const label = index === 0 ? file : pkg || file
      if (label) {
        lines.push(`${index ? '→ ' : ''}${label}${line ? `:${line}` : ''}`)
      }
      if (lines.join('\n').length >= 500) {
        return `${lines.join('\n').slice(0, 497)}...`
      }
    }
  }
  return lines.length ? lines.join('\n') : undefined
}

function applyReachabilityFacts(
  findings: NotificationFinding[],
  facts: unknown,
  enabled: boolean | undefined,
): {
  findings: NotificationFinding[]
  reachabilityFindings: NotificationFinding[]
} {
  if (!enabled) {
    return { findings, reachabilityFindings: [] }
  }
  const output: NotificationFinding[] = findings.map(finding => ({
    ...finding,
    reachability: 'unclassified' as const,
  }))
  const root = asRecord(facts)
  const components = root?.['components']
  if (!Array.isArray(components)) {
    return { findings: output, reachabilityFindings: [] }
  }
  const byIdentity = new Map<
    string,
    {
      state: NonNullable<NotificationFinding['reachability']>
      trace?: string | undefined
    }
  >()
  const factsOnly = new Map<string, NotificationFinding>()
  for (const rawComponent of components) {
    const component = asRecord(rawComponent)
    const purl = component && componentPurl(component)
    const vulnerabilities = component?.['vulnerabilities']
    if (!purl || !Array.isArray(vulnerabilities)) {
      continue
    }
    const normalizedPackage = normalizePurl(purl)
    const reachEntries = Array.isArray(component['reachability'])
      ? component['reachability']
      : []
    for (const rawVulnerability of vulnerabilities) {
      const vulnerability = asRecord(rawVulnerability)
      if (!vulnerability) {
        continue
      }
      // Coana writes an empty GHSA ID and an SVD ID for vulnerabilities without
      // a GHSA.
      const svdId = svdIdOf(vulnerability['svdId'])
      const advisory =
        normalizedAdvisory(vulnerability['ghsaId']) ??
        svdId ??
        normalizedAdvisory(vulnerability['cveId'])
      if (!advisory) {
        continue
      }
      const entry = reachEntries
        .map(asRecord)
        .find(
          item =>
            normalizedAdvisory(item?.['ghsa_id']) === advisory ||
            normalizedAdvisory(item?.['cve_id']) === advisory ||
            (svdId !== undefined && svdIdOf(item?.['svd_id']) === svdId),
        )
      const reachItems = Array.isArray(entry?.['reachability'])
        ? entry['reachability']
        : []
      const applicable = reachItems
        .map(asRecord)
        .filter(item => item?.['type'] !== 'not_applicable')
      if (reachItems.length && !applicable.length) {
        continue
      }
      const reachData = asRecord(vulnerability['reachabilityData'])
      const states = applicable.map(item => ({
        state: reachabilityState(item?.['type'], false),
        trace: reachabilityTrace(item?.['matches']),
      }))
      const reachable = states.find(item => item.state === 'reachable')
      const state =
        reachable?.state ??
        (reachData?.['undeterminableReachability'] === true ||
        states.some(item => item.state === 'potentially reachable')
          ? 'potentially reachable'
          : states.length && states.every(item => item.state === 'unreachable')
            ? 'unreachable'
            : 'unclassified')
      const trace = reachable?.trace
      const identity = `${normalizedPackage}\0${advisory}`
      byIdentity.set(identity, { state, trace })
      const originalSeverity = factsSeverity(
        vulnerability['severity'],
        'unclassified',
      )
      factsOnly.set(identity, {
        packageName:
          typeof component['name'] === 'string'
            ? component['name']
            : String(component['id'] ?? 'unknown'),
        ecosystem: String(component['type']),
        version:
          typeof component['version'] === 'string'
            ? component['version']
            : 'unknown',
        alertType: 'vulnerability',
        severity: factsSeverity(vulnerability['severity'], state),
        originalSeverity,
        action: 'reachability',
        advisoryId: advisory,
        purl,
        reachability: state,
        reachabilityTrace: trace,
        url:
          typeof vulnerability['url'] === 'string'
            ? vulnerability['url']
            : undefined,
      })
    }
  }
  for (const finding of output) {
    const packagePurl = finding.purl ? normalizePurl(finding.purl) : undefined
    if (!packagePurl) {
      continue
    }
    const ids = (finding.advisoryId?.split(',') ?? []).map(normalizedAdvisory)
    if (finding.svdId) {
      ids.push(finding.svdId)
    }
    for (const id of ids) {
      const identity = `${packagePurl}\0${id}`
      const matched = byIdentity.get(identity)
      if (matched) {
        finding.reachability = matched.state
        finding.reachabilityTrace = matched.trace
        factsOnly.delete(identity)
        break
      }
    }
  }
  const reachabilityFindings = Array.from(factsOnly.values())
  return { findings: output, reachabilityFindings }
}

export function summarizeReachability(
  findings: NotificationFinding[],
): string | undefined {
  if (!findings.length) {
    return undefined
  }
  const count = (state: NotificationFinding['reachability']) =>
    findings.filter(finding => finding.reachability === state).length
  return `${findings.length} reachability findings (${count('reachable')} reachable, ${count('potentially reachable')} potentially reachable, ${count('unreachable')} unreachable, ${count('unclassified')} unclassified)`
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
  const reachability = applyReachabilityFacts(
    findingsFromArtifacts(scan),
    context.reachabilityFacts,
    context.reachabilityEnabled,
  )
  return {
    kind: 'scan',
    scanId: context.scanId,
    repository: context.repository,
    branch: context.branch,
    pullRequest: context.pullRequest,
    commitSha: context.commitSha,
    scanUrl: context.scanUrl,
    decision: context.decision,
    reachabilityEnabled: context.reachabilityEnabled ?? false,
    summary: summarize(reachability.findings),
    reachabilitySummary: summarizeReachability(
      reachability.reachabilityFindings,
    ),
    findings: reachability.findings,
    reachabilityFindings: reachability.reachabilityFindings,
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
    svdId: svdIdOf(alert.props?.['svdId']),
    purl: alert.purl ?? undefined,
    introducedBy: alert.introduced_by,
    manifests: alert.manifests,
  }))
  const reachability = applyReachabilityFacts(
    findings,
    context.reachabilityFacts,
    context.reachabilityEnabled,
  )
  return {
    kind: 'diff',
    scanId: result.head_scan_id ?? undefined,
    diffScanId: result.diff_scan_id ?? undefined,
    repository: result.repo ?? context.repository,
    branch: result.branch ?? context.branch,
    pullRequest: context.pullRequest,
    commitSha: result.commit_sha ?? context.commitSha,
    scanUrl: result.diff_url ?? result.report_url ?? undefined,
    decision: result.decision,
    reachabilityEnabled: context.reachabilityEnabled ?? false,
    summary: summarize(reachability.findings),
    reachabilitySummary: summarizeReachability(
      reachability.reachabilityFindings,
    ),
    findings: reachability.findings,
    reachabilityFindings: reachability.reachabilityFindings,
  }
}
