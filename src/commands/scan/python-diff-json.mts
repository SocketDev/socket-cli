import {
  getDiffScanBlocking,
  getMissingDiffFields,
} from './diff-scan-verdict.mts'
import { reportUrl } from './report-url.mts'
import constants from '../../constants.mts'
import { isRecord } from '../../utils/objects.mts'
import { createPurlObject } from '../../utils/purl.mts'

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

export type PythonDiffJsonContext = {
  branch?: string | null | undefined
  commitSha?: string | null | undefined
  legalMode?: boolean | undefined
  repo?: string | null | undefined
  strictBlocking?: boolean | undefined
}

export type PythonCompatiblePackage = {
  id: string | null
  name: string | null
  version: string | null
  ecosystem: string | null
  direct: boolean
  author: string[]
  size: number | null
  transitives: number | null
  introduced_by: Array<[string, string]>
  capabilities: string[]
  is_new: boolean
  author_url: string | null
  url: string | null
  purl: string | null
}

export type PythonCompatibleAlert = {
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
  file: string | null
  start: number | null
  end: number | null
}

export type PythonDiffJson = {
  schema_version: 'python-v1'
  comparison_status: 'complete' | 'skipped' | 'incomplete' | 'unsupported'
  decision: 'pass' | 'fail' | 'not-evaluated' | 'unknown'
  scan_failed: boolean
  new_alerts: PythonCompatibleAlert[]
  unchanged_alerts: PythonCompatibleAlert[]
  removed_alerts: PythonCompatibleAlert[]
  new_packages: PythonCompatiblePackage[]
  updated_packages: PythonCompatiblePackage[]
  removed_packages: PythonCompatiblePackage[]
  replaced_packages: PythonCompatiblePackage[]
  full_scan_id: string | null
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

const emptyArrays = {
  new_alerts: [],
  unchanged_alerts: [],
  removed_alerts: [],
  new_packages: [],
  updated_packages: [],
  removed_packages: [],
  replaced_packages: [],
} satisfies Pick<
  PythonDiffJson,
  | 'new_alerts'
  | 'unchanged_alerts'
  | 'removed_alerts'
  | 'new_packages'
  | 'updated_packages'
  | 'removed_packages'
  | 'replaced_packages'
>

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
  const packagePath = `${namespace ? `${namespace.replace(/^\/+|\/+$/gu, '')}/` : ''}${name}`
  return `${constants.SOCKET_WEBSITE_URL}/${type}/package/${packagePath}/overview/${version}`
}

function authorUrl(artifact: DiffArtifact): string | null {
  if (!artifact.type || !artifact.author?.length) {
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
  if (state?.length) {
    return state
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
): PythonCompatibleAlert['manifest_files'] {
  return getLinks(artifact, group).flatMap(link => link.manifestFiles ?? [])
}

function getDirect(artifact: DiffArtifact, group: DiffArtifactGroup): boolean {
  return getLinks(artifact, group).some(link => link.direct === true)
}

function getIntroducedBy(
  manifestFiles: PythonCompatibleAlert['manifest_files'],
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
        if (artifact.id) {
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
    getLinks(artifact, group).flatMap(link => link.topLevelAncestors ?? []),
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
        const name = ancestor.namespace
          ? `${ancestor.namespace}/${ancestor.name}`
          : ancestor.name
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
): PythonCompatiblePackage {
  const direct = getDirect(artifact, group)
  const manifestFiles = getManifestFiles(artifact, group)
  const purl = packagePurl(artifact)
  const capabilityNames: Record<string, string> = {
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
    direct,
    author: artifact.author ?? [],
    size: artifact.size ?? null,
    transitives: null,
    introduced_by: getIntroducedBy(manifestFiles, direct),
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
  manifestFiles: PythonCompatibleAlert['manifest_files'],
  direct: boolean,
  findingUrl?: string | null,
  introducedBy = getIntroducedBy(manifestFiles, direct),
): PythonCompatibleAlert {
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
    url: findingUrl || packageUrl(artifact),
    file: alert.file ?? null,
    start: alert.start ?? null,
    end: alert.end ?? null,
  }
}

export function mapFullScanAlerts(
  artifacts: readonly SocketArtifact[],
): PythonCompatibleAlert[] {
  return sortedAlerts(
    artifacts.flatMap(artifact =>
      (artifact.alerts ?? []).map(alert =>
        alertFromArtifact(artifact, alert, [], artifact.direct === true),
      ),
    ),
  )
}

function sortedArtifacts(artifacts: DiffArtifact[]): DiffArtifact[] {
  return [...artifacts].sort((a, b) =>
    `${a.type ?? ''}\0${a.namespace ?? ''}\0${a.name ?? ''}\0${a.version ?? ''}\0${a.id ?? ''}`.localeCompare(
      `${b.type ?? ''}\0${b.namespace ?? ''}\0${b.name ?? ''}\0${b.version ?? ''}\0${b.id ?? ''}`,
    ),
  )
}

function sortedAlerts(
  alerts: PythonCompatibleAlert[],
): PythonCompatibleAlert[] {
  return alerts.sort((a, b) =>
    `${a.pkg_type ?? ''}\0${a.purl ?? ''}\0${a.type}\0${a.key}`.localeCompare(
      `${b.pkg_type ?? ''}\0${b.purl ?? ''}\0${b.type}\0${b.key}`,
    ),
  )
}

function alertIdentity(alert: PythonCompatibleAlert): string | undefined {
  if (!alert.purl) {
    return undefined
  }
  const props = alert.props
  const advisory = [props['ghsaId'], props['cveId']].find(
    value => typeof value === 'string' && value.trim(),
  )
  return [alert.pkg_type, alert.purl, alert.type, advisory ?? alert.key]
    .map(value =>
      String(value ?? '')
        .trim()
        .toLowerCase(),
    )
    .join('\0')
}

function selectOutputAlerts(
  changed: PythonCompatibleAlert[],
  unchanged: PythonCompatibleAlert[],
  strictBlocking: boolean,
): PythonCompatibleAlert[] {
  if (!strictBlocking) {
    return sortedAlerts([...changed])
  }
  const selected: PythonCompatibleAlert[] = []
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

function emptyPythonDiffJson(
  comparisonStatus: PythonDiffJson['comparison_status'],
  decision: PythonDiffJson['decision'],
  context: PythonDiffJsonContext,
): PythonDiffJson {
  return {
    schema_version: 'python-v1',
    comparison_status: comparisonStatus,
    decision,
    scan_failed: false,
    ...emptyArrays,
    full_scan_id: null,
    base_scan_id: null,
    head_scan_id: null,
    diff_scan_id: null,
    diff_url: null,
    report_url: null,
    repo: context.repo ?? null,
    branch: context.branch ?? null,
    commit_sha: context.commitSha ?? null,
    legal_mode: context.legalMode ?? false,
  }
}

export function createSkippedPythonDiffJson(
  context: PythonDiffJsonContext = {},
): PythonDiffJson {
  return emptyPythonDiffJson('skipped', 'not-evaluated', context)
}

export function createUnsupportedPythonDiffJson(
  context: PythonDiffJsonContext = {},
): PythonDiffJson {
  return {
    ...emptyPythonDiffJson('unsupported', 'unknown', context),
    error: {
      message:
        'Python-compatible diff JSON requires a pull request comparison or a base.',
      cause:
        'Run in a pull request or pass --base-scan-id or --base-commit-sha.',
    },
  }
}

export function createPythonDiffJsonFailure(
  message: string,
  cause: string | null | undefined,
  context: PythonDiffJsonContext = {},
): PythonDiffJson {
  return {
    ...emptyPythonDiffJson('incomplete', 'unknown', context),
    error: { message, cause: cause ?? null },
  }
}

function fromFailure(
  result: Extract<CResult<unknown>, { ok: false }>,
  context: PythonDiffJsonContext,
): PythonDiffJson {
  return createPythonDiffJsonFailure(result.message, result.cause, context)
}

function mapDiffArtifactAlerts(
  artifact: DiffArtifact,
  alerts: readonly SocketAlert[],
  group: DiffArtifactGroup,
  index: ReadonlyMap<string, IndexedArtifact>,
  linkTo: 'package' | 'alert' = 'package',
): PythonCompatibleAlert[] {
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

/** Retain available findings for notifications while the Python verdict stays incomplete. */
export function availableDiffAlerts(
  diff: DiffScan | undefined,
  strictBlocking: boolean,
  linkTo: 'package' | 'alert' = 'package',
): PythonCompatibleAlert[] {
  const index = indexDiffArtifacts(diff)
  const alerts = (group: DiffArtifactGroup, source: AlertSource = 'alerts') => {
    const artifacts = diff?.artifacts?.[group]
    if (!isArtifactArray(artifacts)) {
      return []
    }
    return artifacts.flatMap(artifact =>
      mapDiffArtifactAlerts(
        artifact,
        (artifact[source] ?? []).filter(
          alert => alert.action === 'error' || alert.action === 'warn',
        ),
        group,
        index,
        linkTo,
      ),
    )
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

export function mapDiffScanToPythonJson(
  result: CResult<DiffScanData>,
  context: PythonDiffJsonContext = {},
): PythonDiffJson {
  if (!result.ok) {
    return fromFailure(result, context)
  }

  const diff = result.data?.diff_scan as DiffScan | undefined
  const artifacts = diff?.artifacts as Partial<DiffArtifacts> | undefined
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
      ...emptyPythonDiffJson('incomplete', 'unknown', actualContext),
      incomplete_fields: incompleteFields,
      full_scan_id:
        typeof diff?.after_full_scan?.id === 'string'
          ? diff.after_full_scan.id
          : null,
      base_scan_id:
        typeof diff?.before_full_scan?.id === 'string'
          ? diff.before_full_scan.id
          : null,
      head_scan_id:
        typeof diff?.after_full_scan?.id === 'string'
          ? diff.after_full_scan.id
          : null,
      diff_scan_id: typeof diff?.id === 'string' ? diff.id : null,
      diff_url: reportUrl(diff?.html_url),
      report_url: diff?.after_full_scan?.id
        ? reportUrl(diff.after_full_scan.html_url)
        : null,
    }
  }

  const completeDiff = diff!
  const completeArtifacts = artifacts!
  const groupArtifacts = {
    added: sortedArtifacts(completeArtifacts.added!),
    updated: sortedArtifacts(completeArtifacts.updated!),
    removed: sortedArtifacts(completeArtifacts.removed!),
    replaced: sortedArtifacts(completeArtifacts.replaced!),
    unchanged: isArtifactArray(completeArtifacts.unchanged)
      ? completeArtifacts.unchanged
      : [],
  }
  const index = indexDiffArtifacts(completeDiff)
  const alertList = (
    group: DiffArtifactGroup,
    source: AlertSource = 'alerts',
  ) =>
    groupArtifacts[group].flatMap(artifact =>
      mapDiffArtifactAlerts(artifact, artifact[source] ?? [], group, index),
    )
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
    schema_version: 'python-v1',
    comparison_status: 'complete',
    decision: getDiffScanBlocking(completeDiff, context.strictBlocking)
      ? 'fail'
      : 'pass',
    scan_failed: scanFailed,
    new_alerts: newAlerts,
    unchanged_alerts: unchangedAlerts,
    removed_alerts: removedAlerts,
    new_packages: groupArtifacts.added
      .filter(artifact => getDirect(artifact, 'added'))
      .map(artifact => packageFromArtifact(artifact, 'added')),
    updated_packages: groupArtifacts.updated
      .filter(artifact => getDirect(artifact, 'updated'))
      .map(artifact => packageFromArtifact(artifact, 'updated')),
    removed_packages: groupArtifacts.removed
      .filter(artifact => getDirect(artifact, 'removed'))
      .map(artifact => packageFromArtifact(artifact, 'removed')),
    replaced_packages: groupArtifacts.replaced
      .filter(artifact => getDirect(artifact, 'replaced'))
      .map(artifact => packageFromArtifact(artifact, 'replaced')),
    full_scan_id: completeDiff.after_full_scan.id,
    base_scan_id: completeDiff.before_full_scan.id,
    head_scan_id: completeDiff.after_full_scan.id,
    diff_scan_id: completeDiff.id ?? null,
    diff_url: reportUrl(completeDiff.html_url),
    report_url: reportUrl(completeDiff.after_full_scan.html_url),
    repo: actualContext.repo ?? null,
    branch: actualContext.branch ?? null,
    commit_sha: actualContext.commitSha ?? null,
    legal_mode: context.legalMode ?? false,
  }
}
