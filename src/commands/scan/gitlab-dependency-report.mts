import { createHash } from 'node:crypto'

import { getSocketDevPackageOverviewUrlFromPurl } from '../../utils/socket-url.mts'

import type {
  SocketArtifact,
  SocketArtifactAlert,
} from '../../utils/alert/artifact.mts'

const GITLAB_NAMESPACE = Buffer.from('6ba7b8109dad11d180b400c04fd430c8', 'hex')

type GitLabIdentifier = {
  type: string
  name: string
  value: string
  url?: string
}

type GitLabVulnerability = {
  id: string
  category: 'dependency_scanning'
  name: string
  message: string
  description: string
  severity: string
  identifiers: GitLabIdentifier[]
  links: Array<{ url: string }>
  location: {
    file: string
    dependency: {
      package: { name: string }
      version: string
      direct: boolean
    }
  }
  solution?: string
}

type GitLabAlert = NonNullable<SocketArtifact['alerts']>[number] & {
  url?: string
  title?: string
  description?: string
  suggestion?: string
}

type GitLabArtifact = SocketArtifact & { namespace?: string; purl?: string }

const severityMap: Record<string, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  middle: 'Medium',
  low: 'Low',
}

const packageManagerMap: Record<string, string> = {
  npm: 'npm',
  pypi: 'pip',
  go: 'go',
  golang: 'go',
  maven: 'maven',
  gem: 'bundler',
  nuget: 'nuget',
  cargo: 'cargo',
}

function uuid5(name: string): string {
  const bytes = createHash('sha1')
    .update(GITLAB_NAMESPACE)
    .update(name, 'utf8')
    .digest()
    .subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function getFindingId(
  ecosystem: string,
  coordinate: string,
  type: string,
  severity: string,
  advisory: string,
  alertKey: string,
  manifest: string,
): string {
  const serialized = JSON.stringify([
    ecosystem,
    coordinate,
    type,
    severity,
    advisory,
    alertKey,
    manifest,
  ])
  let identity = ''
  for (let index = 0; index < serialized.length; index += 1) {
    const code = serialized.charCodeAt(index)
    identity +=
      code > 0x7f
        ? `\\u${code.toString(16).padStart(4, '0')}`
        : serialized[index]
  }
  return uuid5(identity)
}

function getAdvisory(alert: GitLabAlert): string {
  const props = alert.props ?? {}
  const values = ['ghsaId', 'ghsa_id', 'cveId', 'cve_id', 'cve'].flatMap(
    field => {
      const value = props[field]
      return Array.isArray(value) ? value : [value]
    },
  )
  const advisory = values.find(
    (value): value is string => typeof value === 'string' && !!value.trim(),
  )
  return advisory?.trim().toUpperCase() ?? ''
}

function getIdentifiers(alert: GitLabAlert): GitLabIdentifier[] {
  const identifiers: GitLabIdentifier[] = [
    {
      type: 'socket_alert',
      name: `Socket ${alert.type}`,
      value: alert.type,
      ...(alert.url ? { url: alert.url } : {}),
    },
  ]
  const props = alert.props ?? {}
  const seen = new Set<string>()
  const sources: Array<[string[], string, string]> = [
    [['cveId', 'cve_id', 'cve'], 'cve', 'https://nvd.nist.gov/vuln/detail/'],
    [['ghsaId', 'ghsa_id'], 'ghsa', 'https://github.com/advisories/'],
  ]
  for (const [fields, type, prefix] of sources) {
    for (const field of fields) {
      const value = props[field]
      const values =
        typeof value === 'string' ? [value] : Array.isArray(value) ? value : []
      for (const id of values) {
        if (
          typeof id !== 'string' ||
          !id.trim() ||
          seen.has(`${type}:${id.toUpperCase()}`)
        ) {
          continue
        }
        seen.add(`${type}:${id.toUpperCase()}`)
        identifiers.push({ type, name: id, value: id, url: `${prefix}${id}` })
      }
    }
  }
  return identifiers
}

function getLocation(
  artifact: GitLabArtifact,
  artifactsById: Map<string, GitLabArtifact>,
  packageName = artifact.name || 'unknown',
) {
  let manifest: string | undefined
  for (const ancestorId of artifact.topLevelAncestors ?? []) {
    manifest = artifactsById
      .get(ancestorId)
      ?.manifestFiles?.find(entry => entry.file)?.file
    if (manifest) {
      break
    }
  }
  manifest ??= artifact.manifestFiles?.find(entry => entry.file)?.file
  return {
    file: manifest || 'unknown',
    dependency: {
      package: { name: packageName },
      version: artifact.version || 'unknown',
      direct: Boolean(artifact.direct),
    },
  }
}

function getDisplayPackageName(
  ecosystem: string,
  artifact: GitLabArtifact,
): string {
  const packageName = artifact.name || 'unknown'
  const namespace = artifact.namespace?.replace(/^\/+|\/+$/g, '') || ''
  if (!namespace) {
    return packageName
  }
  return ecosystem === 'maven'
    ? `${namespace}:${packageName}`
    : `${namespace}/${packageName}`
}

export function createGitLabDependencyReport(
  artifacts: SocketArtifact[],
  version: string,
  startTime = new Date(),
  selectAlerts: (
    artifact: SocketArtifact,
  ) => SocketArtifactAlert[] = artifact => artifact.alerts ?? [],
): Record<string, unknown> {
  const vulnerabilities: GitLabVulnerability[] = []
  const dependencyFiles = new Map<
    string,
    {
      path: string
      package_manager: string
      dependencies: Array<{ package: { name: string }; version: string }>
    }
  >()
  const seen = new Set<string>()
  const artifactsById = new Map<string, GitLabArtifact>()
  for (const sourceArtifact of artifacts) {
    const artifact = sourceArtifact as GitLabArtifact
    if (artifact.id) {
      artifactsById.set(artifact.id, artifact)
    }
  }

  for (const sourceArtifact of artifacts) {
    const artifact = sourceArtifact as GitLabArtifact
    if (!artifact.alerts?.length) {
      continue
    }
    const ecosystem = artifact.type || ''
    const packageName = artifact.name || 'unknown'
    const displayPackageName = getDisplayPackageName(ecosystem, artifact)
    const packageVersion = artifact.version || 'unknown'
    const location = getLocation(artifact, artifactsById, displayPackageName)
    for (const sourceAlert of selectAlerts(artifact)) {
      const alert = sourceAlert as GitLabAlert
      const namespace = artifact.namespace?.replace(/^\/+|\/+$/g, '') || ''
      const purl =
        artifact.purl ||
        `${ecosystem}/${namespace ? `${namespace}/` : ''}${packageName}@${packageVersion}`
      const normalizedPurl = purl.replace(/^pkg:/, '').replace(/^\/+/, '')
      const coordinate = normalizedPurl.startsWith(`${ecosystem}/`)
        ? normalizedPurl.slice(ecosystem.length + 1)
        : normalizedPurl
      const id = getFindingId(
        ecosystem,
        coordinate,
        alert.type,
        alert.severity || '',
        getAdvisory(alert),
        alert.key || '',
        location.file,
      )
      if (seen.has(id)) {
        continue
      }
      seen.add(id)

      const title = alert.title || alert.type
      const url = alert.url || getSocketDevPackageOverviewUrlFromPurl(artifact)
      vulnerabilities.push({
        id,
        category: 'dependency_scanning',
        name: title,
        message: `${displayPackageName}@${packageVersion}: ${title}`,
        description: alert.description || '',
        severity: severityMap[alert.severity?.toLowerCase() ?? ''] || 'Unknown',
        identifiers: getIdentifiers(alert),
        links: url ? [{ url }] : [],
        location,
        ...(alert.suggestion ? { solution: alert.suggestion } : {}),
      })
    }

    if (location.file !== 'unknown') {
      let dependencyFile = dependencyFiles.get(location.file)
      if (!dependencyFile) {
        dependencyFile = {
          path: location.file,
          package_manager:
            packageManagerMap[ecosystem] || ecosystem || 'unknown',
          dependencies: [],
        }
        dependencyFiles.set(location.file, dependencyFile)
      }
      const duplicate = dependencyFile.dependencies.some(
        dependency =>
          dependency.package.name === displayPackageName &&
          dependency.version === packageVersion,
      )
      if (!duplicate) {
        dependencyFile.dependencies.push({
          package: { name: displayPackageName },
          version: packageVersion,
        })
      }
    }
  }

  const timestamp = startTime.toISOString().replace(/\.\d{3}Z$/, '')
  return {
    version: '15.0.0',
    scan: {
      analyzer: {
        id: 'socket-security',
        name: 'Socket Security',
        version,
        vendor: { name: 'Socket' },
      },
      scanner: {
        id: 'socket-cli',
        name: 'Socket CLI',
        version,
        vendor: { name: 'Socket' },
      },
      type: 'dependency_scanning',
      start_time: timestamp,
      end_time: timestamp,
      status: 'success',
    },
    vulnerabilities,
    dependency_files: [...dependencyFiles.values()],
  }
}
