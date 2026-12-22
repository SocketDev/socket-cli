/**
 * npm package specification utilities for Socket CLI.
 * Parses and handles various npm package specification formats.
 *
 * Supported Formats:
 * - Regular packages: lodash, lodash@4.17.21
 * - Scoped packages: @types/node, @types/node@20.0.0
 * - Version ranges: lodash@^4.0.0, lodash@~4.17.0
 * - Git URLs: git+https://github.com/user/repo.git
 * - File paths: file:../local-package
 * - Aliases: my-alias@npm:real-package@1.0.0
 *
 * Key Functions:
 * - safeNpa: Safe wrapper for npm-package-arg
 * - safeNpmSpecToPurl: Convert npm spec to PURL
 * - safeParseNpmSpec: Parse npm spec to name/version
 *
 * Error Handling:
 * - Returns undefined for invalid specs
 * - Fallback parsing for edge cases
 * - Safe against malformed input
 */

import npmPackageArg from 'npm-package-arg'

import { NPM } from '../constants.mts'
import { createPurlObject } from './purl.mts'

import type { AliasResult } from 'npm-package-arg'

export type {
  AliasResult,
  FileResult,
  HostedGit,
  HostedGitResult,
  RegistryResult,
  Result,
  URLResult,
} from 'npm-package-arg'

export type ParsedPackageSpec = {
  name: string
  version: string | undefined
}

/**
 * Safe wrapper for npm-package-arg that doesn't throw.
 * Returns undefined if parsing fails.
 */
export function safeNpa(
  ...args: Parameters<typeof npmPackageArg>
): ReturnType<typeof npmPackageArg> | undefined {
  try {
    return Reflect.apply(npmPackageArg, undefined, args)
  } catch {}
  return undefined
}

/**
 * Parse npm package specification into name and version.
 * Uses npm-package-arg for proper handling of various spec formats:
 * - Regular packages: lodash, lodash@4.17.21
 * - Scoped packages: @types/node, @types/node@20.0.0
 * - Version ranges: lodash@^4.0.0
 * - Git URLs, file paths, etc.
 *
 * Uses the package string directly if npm-package-arg cannot parse it.
 */
export function safeParseNpmSpec(pkgSpec: string): ParsedPackageSpec {
  // Use npm-package-arg for proper spec parsing.
  const parsed = safeNpa(pkgSpec)

  if (!parsed) {
    // Fallback to simple parsing if npm-package-arg fails.
    // Handle scoped packages first to avoid confusion with version delimiter.
    if (pkgSpec.startsWith('@')) {
      const scopedMatch = pkgSpec.match(/^(@[^/@]+\/[^/@]+)(?:@(.+))?$/)
      if (scopedMatch) {
        return {
          name: scopedMatch[1]!,
          version: scopedMatch[2],
        }
      }
    }

    // Handle regular packages.
    const atIndex = pkgSpec.indexOf('@')
    if (atIndex === -1) {
      return { name: pkgSpec, version: undefined }
    }

    return {
      name: pkgSpec.slice(0, atIndex),
      version: pkgSpec.slice(atIndex + 1),
    }
  }

  // npm aliases carry the target package in subSpec. Use it for PURLs and
  // version extraction so the alias label does not become the package name.
  const spec =
    parsed.type === 'alias' ? (parsed as AliasResult).subSpec : parsed
  const name = spec.name || pkgSpec
  let version: string | undefined

  // Handle different spec types from npm-package-arg.
  if (spec.type === 'tag' || spec.type === 'version' || spec.type === 'range') {
    // For npm registry packages:
    // - type 'tag': latest, beta, etc.
    // - type 'version': exact version like 1.0.0
    // - type 'range': version range like ^1.0.0, ~1.0.0, or * for bare names
    // Don't include '*' as a version - it means "any version".
    if (spec.fetchSpec && spec.fetchSpec !== '*') {
      version = spec.fetchSpec
    }
  } else if (
    spec.type === 'git' ||
    spec.type === 'remote' ||
    spec.type === 'file' ||
    spec.type === 'directory'
  ) {
    // For non-registry specs, use rawSpec if different from name.
    if (
      spec.type !== 'directory' &&
      spec.rawSpec &&
      spec.rawSpec !== spec.name
    ) {
      version = spec.rawSpec
    }
  }

  return { name, version }
}

/**
 * Convert npm package spec to PURL string.
 * Handles various npm spec formats and converts them to standardized PURLs.
 * Preserves the parsed name and version when PURL formatting is unavailable.
 */
export function safeNpmSpecToPurl(pkgSpec: string): string {
  return formatNpmPurl(safeParseNpmSpec(pkgSpec))
}

// Scan requests may leave the machine. Never fall back to a raw URL or path.
export function registryNpmSpecToPurl(pkgSpec: string): string | undefined {
  const parsed = safeNpa(pkgSpec)
  const spec =
    parsed?.type === 'alias' ? (parsed as AliasResult).subSpec : parsed
  if (!spec?.registry || !spec.name) {
    return undefined
  }
  return formatNpmPurl({
    name: spec.name,
    version:
      spec.fetchSpec && spec.fetchSpec !== '*' ? spec.fetchSpec : undefined,
  })
}

function formatNpmPurl({ name, version }: ParsedPackageSpec): string {
  // Create PURL object to ensure proper formatting.
  const purlObj = createPurlObject({
    type: NPM,
    name,
    version,
    throws: false,
  })

  return (
    purlObj?.toString() ?? `pkg:${NPM}/${name}${version ? `@${version}` : ''}`
  )
}

/**
 * Convert npm package spec to PURL string.
 * Handles various npm spec formats and converts them to standardized PURLs.
 */
export function npmSpecToPurl(pkgSpec: string): string {
  return safeNpmSpecToPurl(pkgSpec)
}
