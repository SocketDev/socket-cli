import { cmdFlagValueToArray } from '../../utils/cmd.mts'
import { InputError } from '../../utils/errors.mts'

import type { MeowFlags } from '../../flags.mts'

export const manifestDiscoveryFlags: MeowFlags = {
  includeDirs: {
    type: 'string',
    isMultiple: true,
    description:
      'Scan normally skipped directory names at any depth under each target. Pass comma-separated names or repeat the flag. Project ignores and --exclude-paths still apply.',
  },
  includeModuleFolders: {
    type: 'boolean',
    description:
      'Search node_modules, bower_components and jspm_packages for manifests. Project and path exclusions still apply.',
  },
  excludedEcosystems: {
    type: 'string',
    isMultiple: true,
    description:
      'Skip manifest families, including explicit files. Pass a JSON array, comma-separated names or repeat the flag. Cannot be used with --uv-members or --bazel.',
  },
}

export type ManifestDiscoveryOptions = {
  includeDirs?: readonly string[] | undefined
  excludedEcosystems?: readonly string[] | undefined
}

export function parseManifestDiscoveryFlags(
  flags: Record<string, unknown>,
): ManifestDiscoveryOptions {
  const value = flags['excludedEcosystems']
  const entries = Array.isArray(value) ? value : value ? [value] : []
  const names = new Set<string>()
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = String(entries[i]).trim()
    let parsed: unknown
    if (entry.startsWith('[')) {
      try {
        parsed = JSON.parse(entry)
      } catch {
        throw new InputError(
          '--excluded-ecosystems requires a JSON array of names or comma-separated names.',
        )
      }
    } else {
      parsed = entry.split(',')
    }
    if (
      !Array.isArray(parsed) ||
      !parsed.every(name => typeof name === 'string' && name.trim())
    ) {
      throw new InputError(
        '--excluded-ecosystems requires non-empty ecosystem names.',
      )
    }
    for (let j = 0; j < parsed.length; j += 1) {
      names.add(parsed[j].trim().toLowerCase())
    }
  }
  const includeDirs = [
    ...new Set([
      ...cmdFlagValueToArray(flags['includeDirs']).map(name => name.trim()),
      ...(flags['includeModuleFolders']
        ? ['node_modules', 'bower_components', 'jspm_packages']
        : []),
    ]),
  ]
  for (let i = 0; i < includeDirs.length; i += 1) {
    const dir = includeDirs[i]!
    if (
      !dir ||
      dir === '.' ||
      dir === '..' ||
      dir === '.git' ||
      /[/\\:]/u.test(dir)
    ) {
      throw new InputError(
        '--include-dirs takes directory names, such as coverage or node_modules.',
      )
    }
  }
  return {
    ...(names.size ? { excludedEcosystems: [...names] } : {}),
    ...(includeDirs.length ? { includeDirs } : {}),
  }
}
