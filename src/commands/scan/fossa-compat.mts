import { isRecord } from '../../utils/objects.mts'

import type {
  PythonCompatibleAlert,
  PythonDiffJson,
} from './python-diff-json.mts'

export type FossaPackage = {
  id: string
  name: string | null
  version: string | null
  ecosystem: string
  direct: boolean
  url: string | null
  license: string | null
  licenseAttrib: unknown
  author?: readonly string[] | undefined
  topLevelAncestors?: readonly string[] | undefined
}

function manager(ecosystem: string | null) {
  if (ecosystem === 'pypi') {
    return 'pip'
  }
  if (ecosystem === 'golang') {
    return 'go'
  }
  return ecosystem || 'unknown'
}

function stringList(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value]
  return values.filter(
    (item): item is string => typeof item === 'string' && !!item,
  )
}

function first(...values: unknown[]): unknown {
  return (
    values.find(
      value =>
        value != null &&
        value !== '' &&
        !(Array.isArray(value) && !value.length),
    ) ?? null
  )
}

function numberOrNull(value: unknown) {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !value.trim())
  ) {
    return null
  }
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function licenses(pkg: FossaPackage) {
  const entries: Array<{ attribution: string; name: string }> = []
  if (Array.isArray(pkg.licenseAttrib)) {
    for (const attribution of pkg.licenseAttrib) {
      if (!isRecord(attribution)) {
        continue
      }
      const attribData = attribution['attribData']
      const spdx =
        Array.isArray(attribData) && isRecord(attribData[0])
          ? attribData[0]['spdxExpr']
          : null
      const text =
        typeof attribution['attribText'] === 'string'
          ? attribution['attribText']
          : ''
      if (text || (typeof spdx === 'string' && spdx)) {
        entries.push({
          attribution: text,
          name: typeof spdx === 'string' && spdx ? spdx : pkg.license || '',
        })
      }
    }
  }
  if (entries.length || !pkg.license) {
    return entries
  }
  return [{ attribution: '', name: pkg.license }]
}

function attributionEntry(
  pkg: FossaPackage,
  byId: ReadonlyMap<string, FossaPackage>,
) {
  const paths: string[] = []
  if (!pkg.direct) {
    for (const id of pkg.topLevelAncestors ?? []) {
      const name = byId.get(id)?.name
      if (name) {
        paths.push(`${name} > ${pkg.name}`)
      }
    }
  }
  return {
    authors: pkg.author ?? [],
    dependencyPaths: paths.length ? paths : [pkg.name],
    description: '',
    downloadUrl: '',
    hash: null,
    isGolang: null,
    licenses: licenses(pkg),
    notes: [],
    otherLicenses: [],
    package: pkg.name,
    projectUrl: '',
    source: manager(pkg.ecosystem),
    title: pkg.name,
    version: pkg.version,
  }
}

const metricNames = [
  ['Attack Vector', 'attackVector'],
  ['Attack Complexity', 'attackComplexity'],
  ['Privileges Required', 'privilegesRequired'],
  ['User Interaction', 'userInteraction'],
  ['Scope', 'scope'],
  ['Confidentiality Impact', 'confidentialityImpact'],
  ['Integrity Impact', 'integrityImpact'],
  ['Availability Impact', 'availabilityImpact'],
] as const

function vulnerabilityFields(issue: PythonCompatibleAlert, index: number) {
  const props = issue.props
  const fix = first(
    props['firstPatchedVersionIdentifier'],
    props['partialFix'],
    props['completeFix'],
    props['fixedVersion'],
    props['fixed_version'],
    props['patchedVersion'],
    props['patched_version'],
  )
  const metrics = Array.isArray(props['metrics'])
    ? props['metrics']
    : metricNames.flatMap(([name, key]) =>
        props[key] == null || props[key] === ''
          ? []
          : [{ name, value: props[key] }],
      )
  return {
    type: 'vulnerability',
    containerLayers: { base: 0, other: 0 },
    vulnId: first(
      props['ghsaId'],
      props['cveId'],
      issue.key,
      `socket-vuln-${index}`,
    ),
    title: issue.title || issue.type,
    cve: stringList(first(props['cveId'], props['cve']))[0] ?? null,
    cvss: numberOrNull(first(props['cvssScore'], props['cvss'])),
    severity: issue.severity ?? 'unknown',
    details: first(issue.description, props['overview'], props['note']),
    remediation: {
      partialFix: fix,
      partialFixDistance: props['partialFixDistance'] ?? null,
      completeFix: fix,
      completeFixDistance: props['completeFixDistance'] ?? null,
    },
    metrics,
    cveStatus: props['cveStatus'] ?? null,
    cwes: stringList(first(props['cwes'], props['cwe'])),
    published: props['published'] ?? null,
    affectedVersionRanges: stringList(
      first(
        props['affectedVersionRanges'],
        props['vulnerableVersionRange'],
        props['affected_versions'],
      ),
    ),
    patchedVersionRanges: stringList(
      first(
        props['patchedVersionRanges'],
        props['firstPatchedVersionIdentifier'],
        props['patched_versions'],
      ),
    ),
    cvssVector: props['cvssVector'] ?? null,
    exploitability: props['exploitability'] ?? null,
    epss: {
      score: numberOrNull(first(props['epssScore'], props['epss_score'])),
      percentile: numberOrNull(
        first(props['epssPercentile'], props['epss_percentile']),
      ),
    },
    cpes: stringList(props['cpes']),
    customRiskScore: null,
  }
}

export function collectFossaFindings(report: PythonDiffJson) {
  // A finding can appear in both the diff and the head scan.
  const findings = new Map<string, PythonCompatibleAlert>()
  for (const issue of [...report.new_alerts, ...report.unchanged_alerts]) {
    const { props } = issue
    // The same alert key can have more advisory details on the head scan.
    // Keep the diff action and use the head data to fill missing details.
    const identity = JSON.stringify([
      issue.pkg_id ?? issue.purl,
      issue.type,
      issue.key || [props['ghsaId'], props['cveId']],
    ])
    const previous = findings.get(identity)
    findings.set(
      identity,
      previous
        ? {
            ...previous,
            props: { ...props, ...previous.props },
            title: previous.title || issue.title,
            description: previous.description || issue.description,
          }
        : issue,
    )
  }
  return Array.from(findings.values(), issue => {
    const { props } = issue
    return {
      ...issue,
      title:
        issue.title ||
        stringList(props['title'])[0] ||
        stringList(props['ghsaId'])[0] ||
        stringList(props['cveId'])[0] ||
        null,
      description:
        issue.description ||
        stringList(props['description'])[0] ||
        stringList(props['overview'])[0] ||
        stringList(props['note'])[0] ||
        issue.suggestion,
    }
  })
}

export function buildFossaArtifacts(
  report: PythonDiffJson,
  packages: readonly FossaPackage[],
  findings = collectFossaFindings(report),
) {
  const repo = report.repo || 'socket-default-repo'
  const revision =
    report.full_scan_id || report.head_scan_id || 'unknown-revision'
  const project = {
    branch: report.branch || 'socket-default-branch',
    id: `${repo}$${revision}`,
    project: repo,
    projectId: repo,
    revision,
    url: report.report_url || report.diff_url,
  }
  const byId = new Map(packages.map(pkg => [pkg.id, pkg]))
  const vulnerability = []
  const licensing = []
  const quality = []
  for (const [offset, issue] of findings.entries()) {
    const { props } = issue
    const index = offset + 1
    const pkg = issue.pkg_id ? byId.get(issue.pkg_id) : undefined
    const direct = pkg?.direct ?? false
    const name = pkg?.name || issue.pkg_name
    const version = pkg?.version || issue.pkg_version
    const packageManager = manager(pkg?.ecosystem || issue.pkg_type)
    const refs = [
      ...stringList(props['references']),
      ...stringList(props['url']),
      ...stringList(issue.url),
    ]
    const common = {
      createdAt: props['createdAt'] ?? null,
      source: {
        id: `${packageManager}+${name ?? 'None'}$${version ?? 'None'}`,
        name,
        url: pkg?.url || issue.url,
        version,
        packageManager,
      },
      depths: { direct: Number(direct), deep: Number(!direct) },
      statuses: {
        active: Number(!issue.ignore),
        ignored: Number(issue.ignore),
      },
      projects: [
        {
          id: repo,
          status: 'active',
          depth: direct ? 1 : 2,
          title: repo,
          scannedAt: null,
          analyzedAt: null,
          url: project.url,
          firstFoundAt: null,
          defaultBranch: project.branch,
          latest: true,
          revisionId: project.id,
          revisionScanId: revision,
        },
      ],
      url: issue.url || project.url,
      references: [...new Set(refs)],
    }
    const type = issue.type.toLowerCase()
    if (
      type.includes('license') ||
      issue.category?.toLowerCase() === 'licensing'
    ) {
      const license = pkg?.license ?? null
      licensing.push({
        ...common,
        id: props['id'] || `socket-licensing-${index}`,
        type: !license
          ? 'unlicensed_dependency'
          : issue.type === 'licenseSpdxDisj'
            ? 'policy_conflict'
            : 'policy_flag',
        title: issue.title || 'License Policy Violation',
        details: first(issue.description, props['note'], license),
        license,
        identifiedLicense: license,
      })
    } else if (
      issue.category?.toLowerCase() === 'quality' ||
      /^(?:risk|quality|outdated|unmaintained)/.test(type)
    ) {
      quality.push({
        ...common,
        id: props['id'] || `socket-quality-${index}`,
        type: issue.type || 'quality_issue',
        title: issue.title || issue.type,
        details: first(issue.description, props['note']),
      })
    } else {
      vulnerability.push({
        ...common,
        id: props['id'] || `socket-vulnerability-${index}`,
        ...vulnerabilityFields(issue, index),
      })
    }
  }
  const directDependencies: Array<ReturnType<typeof attributionEntry>> = []
  const deepDependencies: Array<ReturnType<typeof attributionEntry>> = []
  for (const pkg of packages) {
    const target = pkg.direct ? directDependencies : deepDependencies
    target.push(attributionEntry(pkg, byId))
  }
  return {
    analyze: { project, vulnerability, licensing, quality },
    attribution: {
      copyrightsByLicense: {},
      deepDependencies,
      directDependencies,
      licenses: {},
      project: { name: repo, revision },
    },
  }
}
