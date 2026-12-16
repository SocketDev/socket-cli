import { writeCompanionArtifacts } from './companion-artifacts.mts'
import { fetchScanData } from './fetch-report-data.mts'
import { mapFullScanAlerts } from './python-diff-json.mts'
import { sendApiRequest } from '../../utils/api.mts'
import { errorMessage } from '../../utils/errors.mts'
import { isRecord } from '../../utils/objects.mts'
import { createPurlObject, getPurlObject } from '../../utils/purl.mts'
import { getSocketDevPackageOverviewUrlFromPurl } from '../../utils/socket-url.mts'

import type { CompanionPaths } from './companion-artifacts.mts'
import type { PythonDiffJson } from './python-diff-json.mts'
import type { CResult } from '../../types.mts'
import type { SocketArtifact } from '../../utils/alert/artifact.mts'

/** The Socket-native license inventory written by the legal bundle. */
export type SocketLicenseArtifactEntry = {
  id: string
  name: string | null
  version: string | null
  ecosystem: string
  direct: boolean
  url: string | null
  license: string | null
  licenseDetails: unknown
  licenseAttrib: unknown
  purl: string | null
}

function artifactPurl(artifact: SocketArtifact): string | undefined {
  return createPurlObject({
    type: artifact.type,
    namespace: artifact.namespace,
    name: artifact.name,
    version: artifact.version,
    throws: false,
  })?.toString()
}

/** Map API scan artifacts to the package keyed Socket license artifact. */
export function buildSocketLicenseArtifact(
  artifacts: SocketArtifact[],
  metadata: LicenseMetadata[] = [],
): Record<string, SocketLicenseArtifactEntry> {
  const metadataByPurl = new Map(
    metadata.map(item => [licenseMetadataPurl(item), item]),
  )
  const output: Record<string, SocketLicenseArtifactEntry> = {}
  for (const artifact of artifacts) {
    if (!artifact.id) {
      continue
    }
    const purl = artifactPurl(artifact) ?? null
    const enriched = purl ? metadataByPurl.get(normalizePurl(purl)) : undefined
    let url: string | null = null
    if (artifact.type && artifact.name) {
      try {
        url = getSocketDevPackageOverviewUrlFromPurl(artifact)
      } catch {
        // Incomplete package identity does not have a package overview URL.
      }
    }
    output[artifact.id] = {
      id: artifact.id,
      name: artifact.name ?? null,
      version: artifact.version ?? null,
      ecosystem: artifact.type,
      direct: artifact.direct ?? false,
      url,
      license: enriched?.license ?? artifact.license ?? null,
      licenseDetails:
        enriched?.licenseDetails ?? artifact.licenseDetails ?? null,
      licenseAttrib: enriched?.licenseAttrib ?? artifact.licenseAttrib ?? null,
      purl,
    }
  }
  return output
}

type LicenseMetadata = SocketArtifact & { inputPurl?: string | undefined }

function normalizePurl(purl: string): string {
  return getPurlObject(purl, { throws: false })?.toString() ?? purl
}

function licenseMetadataPurl(item: LicenseMetadata): string {
  return normalizePurl(item.inputPurl ?? artifactPurl(item) ?? '')
}

/** Fetch enriched license attribution/details by PURL from Socket's API. */
export async function fetchLicenseMetadata(
  orgSlug: string,
  artifacts: SocketArtifact[],
): Promise<CResult<LicenseMetadata[]>> {
  const purls = artifacts
    .map(artifactPurl)
    .filter((purl): purl is string => typeof purl === 'string' && !!purl)
    .map(normalizePurl)
  const components = Array.from(new Set(purls), purl => ({ purl }))
  if (components.length === 0) {
    return { ok: true, data: [] }
  }
  const metadata: LicenseMetadata[] = []
  const path = `orgs/${encodeURIComponent(orgSlug)}/purl?licenseattrib=true&licensedetails=true&purlErrors=true`
  for (let offset = 0; offset < components.length; offset += 1024) {
    // eslint-disable-next-line no-await-in-loop -- Keep metadata batches serial to avoid API bursts.
    const result = await sendApiRequest<string>(path, {
      method: 'POST',
      body: { components: components.slice(offset, offset + 1024) },
      description: 'license metadata',
      commandPath: 'scan:diff',
      responseFormat: 'text',
    })
    if (!result.ok) {
      return result
    }
    for (const line of result.data.split('\n').filter(Boolean)) {
      let record: unknown
      try {
        record = JSON.parse(line)
      } catch (error) {
        return {
          ok: false,
          message: 'Invalid Socket API response',
          cause: `Could not parse license metadata NDJSON: ${errorMessage(error)}`,
        }
      }
      if (!isRecord(record)) {
        return {
          ok: false,
          message: 'Invalid Socket API response',
          cause: 'License metadata response contained a non-object row.',
        }
      }
      if (
        record['_type'] === 'purlError' &&
        isRecord(record['value']) &&
        record['value']['retryable'] === true
      ) {
        return {
          ok: false,
          message: 'License metadata lookup incomplete',
          cause: `Retry the export to fetch license metadata for ${record['value']['inputPurl']}.`,
        }
      }
      if ('_type' in record) {
        // Unknown PURLs have no available license metadata; retain their
        // inventory row with null metadata rather than failing the bundle.
        continue
      }
      metadata.push(record as LicenseMetadata)
    }
  }
  return { ok: true, data: metadata }
}

export type LegalArtifactPaths = CompanionPaths & {
  licensesFile?: string | undefined
}

/** Fetch complete scan inventory, enrich license metadata, and publish legal files. */
export async function writeSocketLegalArtifacts(
  report: PythonDiffJson,
  orgSlug: string,
  paths: LegalArtifactPaths,
  format: 'socket' | 'fossa' = 'socket',
  scan?: SocketArtifact[],
): Promise<void> {
  if (!report.head_scan_id) {
    throw new Error('Cannot export a license inventory without a head scan ID.')
  }
  if (format === 'fossa' && report.comparison_status !== 'complete') {
    throw new Error(
      'A complete scan comparison is required for FOSSA findings.',
    )
  }
  if (!scan) {
    const scanResult = await fetchScanData(orgSlug, report.head_scan_id, {
      includeLicensePolicy: true,
    })
    if (!scanResult.ok) {
      throw new Error(
        `Could not fetch package license data for scan ${report.head_scan_id}: ${scanResult.cause || scanResult.message}`,
      )
    }
    scan = scanResult.data.scan
  }
  const metadataResult = await fetchLicenseMetadata(orgSlug, scan)
  if (!metadataResult.ok) {
    throw new Error(
      `Could not fetch package license metadata: ${metadataResult.cause || metadataResult.message}`,
    )
  }
  const licenseMap = buildSocketLicenseArtifact(scan, metadataResult.data)
  if (format === 'fossa') {
    const { buildFossaArtifacts, collectFossaFindings } = await import(
      './fossa-compat.mts'
    )
    const packages = scan.flatMap(artifact => {
      const pkg = artifact.id ? licenseMap[artifact.id] : undefined
      return pkg
        ? [
            {
              ...pkg,
              author: artifact.author,
              topLevelAncestors: artifact.topLevelAncestors,
            },
          ]
        : []
    })
    // The diff API can omit existing findings. Use the head scan to include them.
    const findings = collectFossaFindings({
      ...report,
      unchanged_alerts: [
        ...report.unchanged_alerts,
        ...mapFullScanAlerts(scan),
      ],
    })
    const { analyze, attribution } = buildFossaArtifacts(
      report,
      packages,
      findings,
    )
    const { jsonFile = 'fossa-analyze.json', ...companions } = paths
    await writeCompanionArtifacts(
      {
        ...report,
        new_alerts: findings.filter(alert => alert.warn || alert.error),
      },
      orgSlug,
      companions,
      [
        { path: jsonFile, content: `${JSON.stringify(analyze, null, 2)}\n` },
        {
          path: paths.licensesFile ?? 'fossa-sbom.json',
          content: `${JSON.stringify(attribution, null, 2)}\n`,
        },
      ],
    )
    return
  }
  const extraFiles = [
    {
      path: paths.licensesFile ?? 'socket-license.json',
      content: `${JSON.stringify(licenseMap, null, 2)}\n`,
    },
  ]
  await writeCompanionArtifacts(report, orgSlug, paths, extraFiles)
}
