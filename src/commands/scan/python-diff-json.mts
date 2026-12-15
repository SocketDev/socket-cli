import constants from '../../constants.mts'
import { createPurlObject } from '../../utils/purl.mts'

import type { DiffScanData } from './fetch-diff-scan.mts'
import type { CResult } from '../../types.mts'
import type {
  SocketArtifact,
  SocketArtifactAlert,
} from '../../utils/alert/artifact.mts'

type DiffScan = DiffScanData['diff_scan']
type DiffArtifact = DiffScan['artifacts']['added'][number]
type DiffArtifactGroup =
  | 'added'
  | 'updated'
  | 'removed'
  | 'replaced'
  | 'unchanged'
type DiffArtifacts = DiffScan['artifacts']
type ArtifactLink = NonNullable<DiffArtifact['head']>[number]
type SocketAlert = NonNullable<DiffArtifact['alerts']>[number]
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
  const state = group === 'removed' ? artifact.base : artifact.head
  return state ?? []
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
): PythonCompatibleAlert {
  const introducedBy = getIntroducedBy(manifestFiles, direct)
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
    description: null,
    title: null,
    suggestion: alert.fix?.description ?? null,
    next_step_title: null,
    introduced_by: introducedBy,
    manifests: introducedBy.map(([, files]) => files).join(';'),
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
  return [alert.pkg_type, alert.purl, alert.type, advisory ?? '']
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
  const selected = [...changed]
  if (!strictBlocking) {
    return sortedAlerts(selected)
  }
  const seen = new Set(selected.map(alertIdentity).filter(Boolean))
  for (const alert of unchanged) {
    const identity = alertIdentity(alert)
    if (!identity || !seen.has(identity)) {
      selected.push(alert)
      if (identity) {
        seen.add(identity)
      }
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

/** Retain available findings for notifications while the Python verdict stays incomplete. */
export function availableDiffAlerts(
  diff: DiffScan,
  strictBlocking: boolean,
  linkTo: 'package' | 'alert' = 'package',
): PythonCompatibleAlert[] {
  const alerts = (group: DiffArtifactGroup) => {
    const artifacts = diff.artifacts?.[group]
    if (!isArtifactArray(artifacts)) {
      return []
    }
    return artifacts.flatMap(artifact =>
      (artifact.alerts ?? [])
        .filter(alert => alert.action === 'error' || alert.action === 'warn')
        .map(alert =>
          alertFromArtifact(
            artifact,
            alert,
            getManifestFiles(artifact, group),
            getDirect(artifact, group),
            linkTo === 'alert' &&
              'url' in alert &&
              typeof alert['url'] === 'string'
              ? alert['url']
              : undefined,
          ),
        ),
    )
  }
  return selectOutputAlerts(
    [...alerts('added'), ...alerts('updated'), ...alerts('replaced')],
    strictBlocking ? alerts('unchanged') : [],
    strictBlocking,
  )
}

export function getMissingDiffFields(diff: DiffScan | undefined): string[] {
  const artifacts = diff?.artifacts as Partial<DiffArtifacts> | undefined
  const groups = [
    'added',
    'updated',
    'removed',
    'replaced',
    'unchanged',
  ] as const
  const incompleteFields = [
    ...(typeof diff?.id === 'string' && diff.id ? [] : ['diff_scan.id']),
    ...(typeof diff?.before_full_scan?.id === 'string' &&
    diff.before_full_scan.id
      ? []
      : ['diff_scan.before_full_scan.id']),
    ...(typeof diff?.after_full_scan?.id === 'string' && diff.after_full_scan.id
      ? []
      : ['diff_scan.after_full_scan.id']),
    ...groups.flatMap(group =>
      isArtifactArray(artifacts?.[group])
        ? []
        : [`diff_scan.artifacts.${group}`],
    ),
    ...(diff?.incomplete === true ? ['diff_scan.incomplete'] : []),
  ]
  if (!diff || !artifacts) {
    incompleteFields.push('diff_scan')
  }
  return incompleteFields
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
  const incompleteFields = getMissingDiffFields(diff)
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
      diff_url: diff?.html_url ?? null,
      report_url: diff?.after_full_scan?.html_url ?? null,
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
  const alertList = (group: DiffArtifactGroup) =>
    groupArtifacts[group].flatMap(artifact =>
      (artifact.alerts ?? []).map(alert =>
        alertFromArtifact(
          artifact,
          alert,
          getManifestFiles(artifact, group),
          getDirect(artifact, group),
        ),
      ),
    )
  const changedAlerts = sortedAlerts(
    [
      ...alertList('added'),
      ...alertList('updated'),
      ...alertList('replaced'),
    ].filter(alert => alert.action === 'error' || alert.action === 'warn'),
  )
  const unchangedAlerts = sortedAlerts(
    alertList('unchanged').filter(
      alert => alert.action === 'error' || alert.action === 'warn',
    ),
  )
  const newAlerts = selectOutputAlerts(
    changedAlerts,
    unchangedAlerts,
    context.strictBlocking === true,
  )
  const removedAlerts = sortedAlerts(alertList('removed'))
  const changedArtifacts = [
    ...groupArtifacts.added,
    ...groupArtifacts.updated,
    ...groupArtifacts.replaced,
  ]
  const scanFailed = newAlerts.some(alert => alert.error)
  const blocked =
    changedArtifacts.some(artifact =>
      artifact.alerts?.some(alert => alert.action === 'error'),
    ) ||
    (context.strictBlocking === true &&
      groupArtifacts.unchanged.some(artifact =>
        artifact.alerts?.some(alert => alert.action === 'error'),
      ))

  return {
    schema_version: 'python-v1',
    comparison_status: 'complete',
    decision: blocked ? 'fail' : 'pass',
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
    diff_scan_id: completeDiff.id,
    diff_url: completeDiff.html_url,
    report_url: completeDiff.after_full_scan.html_url ?? null,
    repo: actualContext.repo ?? null,
    branch: actualContext.branch ?? null,
    commit_sha: actualContext.commitSha ?? null,
    legal_mode: context.legalMode ?? false,
  }
}
