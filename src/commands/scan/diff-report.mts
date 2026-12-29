import {
  getDiffScanBlocking,
  getMissingDiffFields,
} from './diff-scan-verdict.mts'
import { reportUrl } from './report-url.mts'
import constants from '../../constants.mts'
import { isRecord } from '../../utils/objects.mts'
import { createPurlObject } from '../../utils/purl.mts'
import {
  getSocketDevAlertUrl,
  getSocketDevPackageOverviewUrl,
} from '../../utils/socket-url.mts'

import type { DiffArtifact, DiffScanData } from './fetch-diff-scan.mts'
import type { CResult } from '../../types.mts'
import type {
  SocketArtifact,
  SocketArtifactAlert,
} from '../../utils/alert/artifact.mts'

type DiffScan = DiffScanData['diff_scan']
type DiffArtifactGroup =
  | 'added'
  | 'updated'
  | 'removed'
  | 'replaced'
  | 'unchanged'
type DiffArtifacts = DiffScan['artifacts']
type ArtifactLink = Pick<
  NonNullable<DiffArtifact['head']>[number],
  'direct' | 'manifestFiles' | 'topLevelAncestors'
>
type SocketAlert = NonNullable<DiffArtifact['alerts']>[number]
type AlertSource = 'alerts' | 'existingAlerts'
type PackageIdentity = Pick<
  DiffArtifact,
  'name' | 'namespace' | 'type' | 'version'
>

export type DiffReportContext = {
  requested?: { oldId?: string | undefined; newId?: string | undefined }
  oldScan?: { id: string; url: string | null } | undefined
  newScan?: { id: string; url: string | null } | undefined
  branch?: string | null | undefined
  commitSha?: string | null | undefined
  legalMode?: boolean | undefined
  repo?: string | null | undefined
  strictBlocking?: boolean | undefined
}

export type DiffReportPackage = {
  id: string | null
  name: string | null
  version: string | null
  ecosystem: string | null
  direct: boolean
  author: string[]
  size: number | null
  scores: Record<string, unknown>
  transitives: number | null
  introduced_by: Array<[string, string]>
  capabilities: string[]
  is_new: boolean
  author_url: string | null
  url: string | null
  purl: string | null
}

export type DiffReportAlert = {
  pkg_type: string | null
  pkg_name: string | null
  pkg_version: string | null
  pkg_id: string | null
  props: Record<string, unknown>
  key: string
  type: string
  severity: string | null
  category: string | null
  action: string | null
  error: boolean
  warn: boolean
  ignore: boolean
  monitor: boolean
  description: string | null
  title: string | null
  suggestion: string | null
  next_step_title: string | null
  introduced_by: Array<[string, string]>
  manifests: string
  manifest_files: Array<{ file: string; start?: number; end?: number }>
  direct: boolean
  purl: string | null
  url: string | null
  package_url: string | null
  info_url: string | null
  file: string | null
  start: number | null
  end: number | null
}

export type DiffReport = {
  ok: boolean
  skipped?: true
  reason?: 'no-manifest-changes'
  schema_version: '1'
  comparison_status: 'complete' | 'skipped' | 'incomplete' | 'unsupported'
  decision: 'pass' | 'fail' | 'not-evaluated' | 'unknown'
  scan_failed: boolean
  new_alerts: DiffReportAlert[]
  unchanged_alerts: DiffReportAlert[]
  removed_alerts: DiffReportAlert[]
  new_packages: DiffReportPackage[]
  updated_packages: DiffReportPackage[]
  removed_packages: DiffReportPackage[]
  replaced_packages: DiffReportPackage[]
  full_scan_id: string | null
  old_scan_id: string | null
  old_scan_url: string | null
  new_scan_id: string | null
  new_scan_url: string | null
  base_scan_id: string | null
  head_scan_id: string | null
  diff_scan_id: string | null
  diff_url: string | null
  report_url: string | null
  repo: string | null
  branch: string | null
  commit_sha: string | null
  legal_mode: boolean
  incomplete_fields?: string[]
  error?: { message: string; cause?: string | null }
}

function packageNamespace(value: string | undefined): string {
  return typeof value === 'string' ? value.replace(/^\/+|\/+$/gu, '') : ''
}

export function scanPackageName(
  name: string | undefined,
  namespace: string | undefined,
): string {
  if (!name) {
    return 'unknown'
  }
  const prefix = packageNamespace(namespace)
  return prefix ? `${prefix}/${name}` : name
}

function packagePurl(artifact: PackageIdentity): string | null {
  const { name, namespace, type, version } = artifact
  if (!type || !name) {
    return null
  }
  const purl = createPurlObject({
    type,
    namespace,
    name,
    version,
    throws: false,
  })
  return purl?.toString().replace(/^pkg:/u, '') ?? null
}

function packageUrl(artifact: PackageIdentity): string | null {
  const { name, namespace, type, version } = artifact
  if (!type || !name || !version) {
    return null
  }
  const packagePath = scanPackageName(name, namespace)
  return `${constants.SOCKET_WEBSITE_URL}/${type}/package/${packagePath}/overview/${version}`
}

function linkSegment(value: string): string | null {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value === '.' ||
    value === '..'
  ) {
    return null
  }
  try {
    return encodeURIComponent(value).replaceAll('%40', '@')
  } catch {
    // A malformed Unicode value must not stop the report.
    return null
  }
}

function packageOverview({
  name,
  namespace,
  type,
  version,
}: PackageIdentity): string | null {
  if (
    !type ||
    typeof name !== 'string' ||
    !name ||
    !version ||
    !/^[a-z][a-z0-9.+-]*$/iu.test(type)
  ) {
    return null
  }
  const ecosystem = type.toLowerCase() as typeof type
  const release = linkSegment(version)
  if (!release) {
    return null
  }
  if (ecosystem === 'maven') {
    const group = packageNamespace(namespace)
    const coordinates = group ? [group, name] : name.split(':')
    if (
      coordinates.length !== 2 ||
      coordinates.some(part => !/^[a-z0-9_.-]+$/iu.test(part))
    ) {
      return null
    }
    const path = coordinates.map(linkSegment)
    return path.includes(null)
      ? null
      : getSocketDevPackageOverviewUrl(ecosystem, path.join(':'), release)
  }
  const path = scanPackageName(name, namespace).split('/').map(linkSegment)
  return path.includes(null)
    ? null
    : getSocketDevPackageOverviewUrl(ecosystem, path.join('/'), release)
}

function authorUrl(artifact: DiffArtifact): string | null {
  if (
    !artifact.type ||
    !Array.isArray(artifact.author) ||
    !artifact.author.length
  ) {
    return null
  }
  return artifact.author
    .map(
      author =>
        `[${author}](https://socket.dev/${artifact.type}/user/${author})`,
    )
    .join(',')
}

function getLinks(
  artifact: DiffArtifact,
  group: DiffArtifactGroup,
): ArtifactLink[] {
  const state =
    group === 'removed' || group === 'replaced' ? artifact.base : artifact.head
  if (Array.isArray(state) && state.length) {
    return state.filter(isRecord)
  }
  // Some diff responses provide link data directly on the artifact.
  const { direct, manifestFiles, topLevelAncestors } =
    artifact as DiffArtifact & Partial<ArtifactLink>
  return [
    {
      direct: direct === true,
      manifestFiles: Array.isArray(manifestFiles)
        ? manifestFiles.filter(
            file => isRecord(file) && typeof file['file'] === 'string',
          )
        : [],
      topLevelAncestors: Array.isArray(topLevelAncestors)
        ? topLevelAncestors.filter(id => typeof id === 'string')
        : [],
    },
  ]
}

function getManifestFiles(
  artifact: DiffArtifact,
  group: DiffArtifactGroup,
): DiffReportAlert['manifest_files'] {
  return getLinks(artifact, group).flatMap(link =>
    Array.isArray(link.manifestFiles)
      ? link.manifestFiles.filter(file => typeof file?.file === 'string')
      : [],
  )
}

function getDirect(artifact: DiffArtifact, group: DiffArtifactGroup): boolean {
  return getLinks(artifact, group).some(link => link.direct === true)
}

function getIntroducedBy(
  manifestFiles: DiffReportAlert['manifest_files'],
  direct: boolean,
): Array<[string, string]> {
  const files = manifestFiles.map(({ file }) => file).filter(Boolean)
  return direct && files.length ? [['direct', files.join(';')]] : []
}

type IndexedArtifact = { artifact: DiffArtifact; unchanged: boolean }

function indexDiffArtifacts(
  diff: DiffScan | undefined,
): Map<string, IndexedArtifact> {
  const index = new Map<string, IndexedArtifact>()
  for (const [kind, group] of Object.entries(diff?.artifacts ?? {})) {
    if (isArtifactArray(group)) {
      for (const artifact of group) {
        if (artifact?.id) {
          index.set(artifact.id, { artifact, unchanged: kind === 'unchanged' })
        }
      }
    }
  }
  return index
}

function transitiveIntroducedBy(
  artifact: DiffArtifact,
  group: DiffArtifactGroup,
  index: ReadonlyMap<string, IndexedArtifact>,
): Array<[string, string]> {
  const ancestorIds = new Set(
    getLinks(artifact, group).flatMap(link =>
      Array.isArray(link.topLevelAncestors) ? link.topLevelAncestors : [],
    ),
  )
  const introducedBy: Array<[string, string]> = []
  for (const id of ancestorIds) {
    const indexed = index.get(id)
    const ancestor = indexed?.artifact
    if (ancestor?.type && ancestor.name && ancestor.version) {
      const manifests = new Set(
        getManifestFiles(ancestor, group)
          .map(file => file.file)
          .filter(Boolean),
      )
      if (
        !manifests.size &&
        indexed?.unchanged &&
        (group === 'removed' || group === 'replaced')
      ) {
        for (const { file } of getManifestFiles(ancestor, 'unchanged')) {
          if (file) {
            manifests.add(file)
          }
        }
      }
      if (manifests.size) {
        const name = scanPackageName(ancestor.name, ancestor.namespace)
        introducedBy.push([
          `${ancestor.type}/${name}@${ancestor.version}`,
          [...manifests].join(';'),
        ])
      }
    }
  }
  return introducedBy
}

function packageFromArtifact(
  artifact: DiffArtifact,
  group: DiffArtifactGroup,
): DiffReportPackage {
  const manifestFiles = getManifestFiles(artifact, group)
  const purl = packagePurl(artifact)
  const capabilityNames: Record<string, string | null> = {
    __proto__: null,
    envVars: 'Environment Variables',
    networkAccess: 'Network Access',
    filesystemAccess: 'File System Access',
    shellAccess: 'Shell Access',
    usesEval: 'Uses Eval',
    unsafe: 'Unsafe',
  }
  const capabilities =
    artifact.alerts
      ?.flatMap(alert =>
        capabilityNames[alert.type] ? [capabilityNames[alert.type]!] : [],
      )
      .filter((value, index, values) => values.indexOf(value) === index)
      .sort() ?? []
  return {
    id: artifact.id ?? null,
    name: artifact.name ?? null,
    version: artifact.version ?? null,
    ecosystem: artifact.type ?? null,
    direct: true,
    author: Array.isArray(artifact.author) ? artifact.author : [],
    size: artifact.size ?? null,
    scores: isRecord(artifact.score) ? { ...artifact.score } : {},
    transitives: null,
    introduced_by: getIntroducedBy(manifestFiles, true),
    capabilities,
    is_new: false,
    author_url: authorUrl(artifact),
    url: packageUrl(artifact),
    purl,
  }
}

function alertFromArtifact(
  artifact: PackageIdentity & Pick<DiffArtifact, 'id'>,
  alert: SocketAlert | SocketArtifactAlert,
  manifestFiles: DiffReportAlert['manifest_files'],
  direct: boolean,
  findingUrl?: string | null,
  introducedBy = getIntroducedBy(manifestFiles, direct),
): DiffReportAlert {
  const alertType = linkSegment(alert.type)
  const packageLink = packageOverview(artifact)
  return {
    pkg_type: artifact.type ?? null,
    pkg_name: artifact.name ?? null,
    pkg_version: artifact.version ?? null,
    pkg_id: artifact.id ?? null,
    props: alert.props ?? {},
    key: alert.key,
    type: alert.type,
    severity: alert.severity ?? null,
    category: alert.category ?? null,
    action: alert.action ?? null,
    error: alert.action === 'error',
    warn: alert.action === 'warn',
    ignore: alert.action === 'ignore',
    monitor: alert.action === 'monitor',
    description:
      'description' in alert && typeof alert['description'] === 'string'
        ? alert['description']
        : null,
    title:
      'title' in alert && typeof alert['title'] === 'string'
        ? alert['title']
        : null,
    suggestion: alert.fix?.description ?? null,
    next_step_title: null,
    introduced_by: introducedBy,
    manifests: [
      ...new Set(introducedBy.flatMap(([, files]) => files.split(';'))),
    ].join(';'),
    manifest_files: manifestFiles,
    direct,
    purl: packagePurl(artifact),
    url:
      reportUrl(findingUrl) ?? packageLink ?? reportUrl(packageUrl(artifact)),
    package_url: packageLink,
    info_url: alertType ? getSocketDevAlertUrl(alertType) : null,
    file: alert.file ?? null,
    start: alert.start ?? null,
    end: alert.end ?? null,
  }
}

export function mapFullScanAlerts(
  artifacts: readonly SocketArtifact[],
): DiffReportAlert[] {
  return sortedAlerts(
    artifacts.flatMap(artifact =>
      (artifact.alerts ?? []).map(alert =>
        alertFromArtifact(artifact, alert, [], artifact.direct === true),
      ),
    ),
  )
}

function directPackages(
  artifacts: DiffArtifacts,
  group: Exclude<DiffArtifactGroup, 'unchanged'>,
): DiffReportPackage[] {
  const seen = new Map<string, DiffReportPackage>()
  const packages: DiffReportPackage[] = []
  for (const artifact of artifacts[group]) {
    if (!getDirect(artifact, group)) {
      continue
    }
    const { name, namespace, type, version } = artifact
    const pkg = packageFromArtifact(artifact, group)
    // A partial identity cannot prove a duplicate.
    if (type && name && version) {
      const key = JSON.stringify([
        type,
        packageNamespace(namespace),
        name,
        version,
      ])
      const previous = seen.get(key)
      if (previous) {
        previous.capabilities = [
          ...new Set([...previous.capabilities, ...pkg.capabilities]),
        ].sort()
        const sources = new Map<string, Set<string>>()
        for (const [name, files] of [
          ...previous.introduced_by,
          ...pkg.introduced_by,
        ]) {
          const merged = sources.get(name) ?? new Set<string>()
          for (const file of files.split(';')) {
            merged.add(file)
          }
          sources.set(name, merged)
        }
        previous.introduced_by = [...sources].map(([name, files]) => [
          name,
          [...files].join(';'),
        ])
        continue
      }
      seen.set(key, pkg)
    }
    packages.push(pkg)
  }
  return packages
}

function sortedAlerts(alerts: DiffReportAlert[]): DiffReportAlert[] {
  return alerts.sort((a, b) =>
    `${a.pkg_type ?? ''}\0${a.purl ?? ''}\0${a.type}\0${a.key}`.localeCompare(
      `${b.pkg_type ?? ''}\0${b.purl ?? ''}\0${b.type}\0${b.key}`,
    ),
  )
}

function alertIdentity(alert: DiffReportAlert): string | undefined {
  if (!alert.purl) {
    return undefined
  }
  const props = alert.props
  const advisory = [props['ghsaId'], props['cveId']].find(
    value => typeof value === 'string' && value.trim(),
  )
  // Package paths and versions can be case-sensitive, even for one advisory.
  return JSON.stringify([
    alert.purl,
    alert.type,
    typeof advisory === 'string' ? advisory.trim().toLowerCase() : alert.key,
  ])
}

function selectOutputAlerts(
  changed: DiffReportAlert[],
  unchanged: DiffReportAlert[],
  strictBlocking: boolean,
): DiffReportAlert[] {
  if (!strictBlocking) {
    return sortedAlerts([...changed])
  }
  const selected: DiffReportAlert[] = []
  const seen = new Map<string, number>()
  for (const alert of [...changed, ...unchanged]) {
    const identity = alertIdentity(alert)
    const index = identity === undefined ? undefined : seen.get(identity)
    if (index === undefined) {
      if (identity) {
        seen.set(identity, selected.length)
      }
      selected.push(alert)
    } else if (alert.error && !selected[index]?.error) {
      selected[index] = alert
    }
  }
  return sortedAlerts(selected)
}

function isArtifactArray(value: unknown): value is DiffArtifact[] {
  return Array.isArray(value)
}

function scanReferences(
  diff?: DiffScan,
  { newScan: created, oldScan: baseline, requested }: DiffReportContext = {},
) {
  const before = diff?.before_full_scan
  const after = diff?.after_full_scan
  const oldId =
    typeof before?.id === 'string' && before.id
      ? before.id
      : (baseline?.id ?? null)
  const newId =
    typeof after?.id === 'string' && after.id ? after.id : (created?.id ?? null)
  const newUrl =
    (newId && after?.id === newId ? reportUrl(after.html_url) : null) ??
    (created?.id === newId ? reportUrl(created.url) : null)
  return {
    // A request can fail before the server confirms either ID. Keep those
    // inputs out of head_scan_id, which starts follow-up downloads.
    old_scan_id: oldId ?? requested?.oldId ?? null,
    new_scan_id: newId ?? requested?.newId ?? null,
    old_scan_url:
      (oldId && before?.id === oldId ? reportUrl(before.html_url) : null) ??
      (baseline?.id === oldId ? reportUrl(baseline.url) : null),
    new_scan_url: newUrl,
    full_scan_id: newId,
    base_scan_id: oldId,
    head_scan_id: newId,
    diff_scan_id: typeof diff?.id === 'string' && diff.id ? diff.id : null,
    diff_url: reportUrl(diff?.html_url),
    report_url: newUrl,
  }
}

function emptyDiffReport(
  comparisonStatus: DiffReport['comparison_status'],
  decision: DiffReport['decision'],
  context: DiffReportContext,
  diff?: DiffScan,
): DiffReport {
  return {
    schema_version: '1',
    ok: false,
    comparison_status: comparisonStatus,
    decision,
    scan_failed: false,
    new_alerts: [],
    unchanged_alerts: [],
    removed_alerts: [],
    new_packages: [],
    updated_packages: [],
    removed_packages: [],
    replaced_packages: [],
    ...scanReferences(diff, comparisonStatus === 'incomplete' ? context : {}),
    repo: context.repo ?? null,
    branch: context.branch ?? null,
    commit_sha: context.commitSha ?? null,
    legal_mode: context.legalMode ?? false,
  }
}

export function createSkippedDiffReport(
  context: DiffReportContext = {},
): DiffReport {
  return {
    ...emptyDiffReport('skipped', 'not-evaluated', context),
    ok: true,
    skipped: true,
    reason: 'no-manifest-changes',
  }
}

export function createUnsupportedDiffReport(
  context: DiffReportContext = {},
): DiffReport {
  return {
    ...emptyDiffReport('unsupported', 'unknown', context),
    error: {
      message: 'This report needs a pull request comparison or a base scan.',
      cause:
        'Run in a pull request or pass --base-scan-id or --base-commit-sha.',
    },
  }
}

export function createDiffReportFailure(
  message: string,
  cause: string | null | undefined,
  context: DiffReportContext = {},
): DiffReport {
  return {
    ...emptyDiffReport('incomplete', 'unknown', context),
    error: { message, cause: cause ?? null },
  }
}

function fromFailure(
  result: Extract<CResult<unknown>, { ok: false }>,
  context: DiffReportContext,
): DiffReport & CResult<DiffScanData> {
  return {
    ...createDiffReportFailure(result.message, result.cause, context),
    ...result,
  }
}

function mapDiffArtifactAlerts(
  artifact: DiffArtifact,
  alerts: readonly SocketAlert[],
  group: DiffArtifactGroup,
  index: ReadonlyMap<string, IndexedArtifact>,
  linkTo: 'package' | 'alert' = 'package',
): DiffReportAlert[] {
  if (!alerts.length) {
    return []
  }
  const manifestFiles = getManifestFiles(artifact, group)
  const direct = getDirect(artifact, group)
  const introducedBy = direct
    ? getIntroducedBy(manifestFiles, true)
    : transitiveIntroducedBy(artifact, group, index)
  return alerts.map(alert =>
    alertFromArtifact(
      artifact,
      alert,
      manifestFiles,
      direct,
      linkTo === 'alert' && 'url' in alert && typeof alert['url'] === 'string'
        ? alert['url']
        : undefined,
      introducedBy,
    ),
  )
}

/** Retain available findings for notifications while the verdict stays incomplete. */
export function availableDiffAlerts(
  diff: DiffScan | undefined,
  strictBlocking: boolean,
  linkTo: 'package' | 'alert' = 'package',
): DiffReportAlert[] {
  const index = indexDiffArtifacts(diff)
  const alerts = (group: DiffArtifactGroup, source: AlertSource = 'alerts') => {
    const artifacts = diff?.artifacts?.[group]
    if (!isArtifactArray(artifacts)) {
      return []
    }
    return artifacts.flatMap(artifact => {
      if (!artifact || !Array.isArray(artifact[source])) {
        return []
      }
      return mapDiffArtifactAlerts(
        artifact,
        artifact[source].filter(
          alert => alert?.action === 'error' || alert?.action === 'warn',
        ),
        group,
        index,
        linkTo,
      )
    })
  }
  return selectOutputAlerts(
    [...alerts('added'), ...alerts('updated')],
    strictBlocking
      ? [
          ...alerts('unchanged'),
          ...alerts('added', 'existingAlerts'),
          ...alerts('updated', 'existingAlerts'),
        ]
      : [],
    strictBlocking,
  )
}

export function mapDiffScanToReport(
  result: CResult<DiffScanData>,
  context: DiffReportContext = {},
): DiffReport & CResult<DiffScanData> {
  if (!result.ok) {
    return fromFailure(result, context)
  }

  const diff = result.data?.diff_scan as DiffScan | undefined
  const afterScan = diff?.after_full_scan
  const actualContext = {
    ...context,
    repo:
      typeof afterScan?.repository_slug === 'string' &&
      afterScan.repository_slug
        ? afterScan.repository_slug
        : context.repo,
    branch:
      typeof afterScan?.branch === 'string' && afterScan.branch
        ? afterScan.branch
        : context.branch,
    commitSha:
      typeof afterScan?.commit_hash === 'string' && afterScan.commit_hash
        ? afterScan.commit_hash
        : context.commitSha,
  }
  const incompleteFields = getMissingDiffFields(diff, result.data?.incomplete)
  if (incompleteFields.length) {
    return {
      ...emptyDiffReport('incomplete', 'unknown', actualContext, diff),
      ...result,
      incomplete_fields: incompleteFields,
    }
  }

  const completeDiff = diff!
  const groupArtifacts = completeDiff.artifacts
  const index = indexDiffArtifacts(completeDiff)
  const alertList = (
    group: DiffArtifactGroup,
    source: AlertSource = 'alerts',
  ) => {
    const entries = groupArtifacts[group]
    if (!isArtifactArray(entries)) {
      return []
    }
    return entries.flatMap(artifact =>
      mapDiffArtifactAlerts(artifact, artifact[source] ?? [], group, index),
    )
  }
  const changedAlerts = sortedAlerts(
    [...alertList('added'), ...alertList('updated')].filter(
      alert => alert.action === 'error' || alert.action === 'warn',
    ),
  )
  const unchangedAlerts = sortedAlerts(
    [
      ...alertList('unchanged'),
      ...(context.strictBlocking
        ? [
            ...alertList('added', 'existingAlerts'),
            ...alertList('updated', 'existingAlerts'),
          ]
        : []),
    ].filter(alert => alert.action === 'error' || alert.action === 'warn'),
  )
  const newAlerts = selectOutputAlerts(
    changedAlerts,
    unchangedAlerts,
    context.strictBlocking === true,
  )
  const removedAlerts = sortedAlerts([
    ...alertList('removed'),
    ...alertList('replaced'),
  ])
  const scanFailed = newAlerts.some(alert => alert.error)

  return {
    ...result,
    schema_version: '1',
    comparison_status: 'complete',
    decision: getDiffScanBlocking(completeDiff, context.strictBlocking)
      ? 'fail'
      : 'pass',
    scan_failed: scanFailed,
    new_alerts: newAlerts,
    unchanged_alerts: unchangedAlerts,
    removed_alerts: removedAlerts,
    new_packages: directPackages(groupArtifacts, 'added'),
    updated_packages: directPackages(groupArtifacts, 'updated'),
    removed_packages: directPackages(groupArtifacts, 'removed'),
    replaced_packages: directPackages(groupArtifacts, 'replaced'),
    ...scanReferences(completeDiff, context),
    repo: actualContext.repo ?? null,
    branch: actualContext.branch ?? null,
    commit_sha: actualContext.commitSha ?? null,
    legal_mode: context.legalMode ?? false,
  }
}
