import path from 'node:path'

import { resolveCompanionPaths } from './companion-artifacts.mts'
import { InputError } from '../../utils/errors.mts'

import type { MeowFlags } from '../../flags.mts'

export const diffReportFlags: MeowFlags = {
  saveReport: {
    type: 'boolean',
    description:
      'Save the JSON report, summary, report link, and CycloneDX SBOM',
  },
  legalFormat: {
    type: 'string',
    description: 'Choose the legal export format: socket or fossa',
  },
  legal: {
    type: 'boolean',
    description:
      'Save the Socket legal bundle, including the package license inventory',
  },
  jsonFile: {
    type: 'string',
    description: 'Save the JSON report to this file',
  },
  summaryFile: {
    type: 'string',
    description: 'Save the comparison summary to this file',
  },
  reportLinkFile: {
    type: 'string',
    description: 'Save the report URL to this file when available',
  },
  sbomFile: {
    type: 'string',
    description: 'Export the head scan as CycloneDX JSON to this file',
  },
  licenseFile: {
    type: 'string',
    description: 'Save the Socket license inventory to this file',
  },
}

export const submittedFilesFlags: MeowFlags = {
  saveSubmittedFilesList: {
    type: 'string',
    description:
      'Write a JSON file listing submitted manifest paths relative to the scan root.',
  },
  saveManifestTar: {
    type: 'string',
    description:
      'Save submitted manifest and generated input files to a compressed tar.gz archive.',
  },
}

export const DEFAULT_GITLAB_SECURITY_FILE = 'gl-dependency-scanning-report.json'

export const gitlabReportFlags: MeowFlags = {
  enableGitlabSecurity: {
    type: 'boolean',
    default: false,
    description: 'Write a GitLab Dependency Scanning report',
  },
  gitlabSecurityFile: {
    type: 'string',
    description: 'Output path for the GitLab Dependency Scanning report',
  },
}

export function hasDuplicatePaths(paths: string[]): boolean {
  return new Set(paths.map(dest => path.resolve(dest))).size !== paths.length
}

export function parseDiffReportFlags(flags: Record<string, unknown>) {
  if (flags['jsonFormat'] !== undefined) {
    throw new InputError(
      'Drop --json-format. Use `socket scan diff --json` or `socket ci`.',
    )
  }
  const legalFormat = String(flags['legalFormat'] ?? '')
  const fossa = legalFormat === 'fossa'
  const companionPaths = resolveCompanionPaths(
    Boolean(
      flags['saveReport'] || flags['legal'] || legalFormat === 'socket',
    ) && !fossa,
    {
      jsonFile: flags['jsonFile'] as string | undefined,
      summaryFile: flags['summaryFile'] as string | undefined,
      reportLinkFile: flags['reportLinkFile'] as string | undefined,
      sbomFile: flags['sbomFile'] as string | undefined,
    },
  )
  if (fossa) {
    companionPaths.jsonFile ??= 'fossa-analyze.json'
    companionPaths.summaryFile ??= 'fossa-test.txt'
    companionPaths.reportLinkFile ??= 'fossa-link.txt'
  }
  const licensesFile = flags['licenseFile']
    ? String(flags['licenseFile'])
    : fossa
      ? 'fossa-sbom.json'
      : flags['legal'] || legalFormat === 'socket'
        ? 'socket-license.json'
        : undefined
  const destinations = Object.values(companionPaths).filter(
    (dest): dest is string => Boolean(dest),
  )
  if (licensesFile) {
    destinations.push(licensesFile)
  }
  return { companionPaths, licensesFile, fossa, legalFormat, destinations }
}
