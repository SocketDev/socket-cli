import { joinAnd } from '../../utils/arrays.mts'
import { InputError } from '../../utils/errors.mts'
import { camelToKebab } from '../../utils/strings.mts'
import { rejectIncludeToolingFlags } from '../manifest/manifest-flags.mts'
import { DSI_SETUP_COMMAND } from '../manifest/run-manifest-facts.mts'
import {
  DSI_BUILD_TIMEOUT_KEY,
  MANIFEST_BUILD_TIMEOUT_KEY,
} from './reachability-flags.mts'

import type { MeowFlags } from '../../flags.mts'

// Options `socket manifest dynamic-sbom-inference` and the scan commands both
// take, under different flags.
const RENAMED_FLAGS: ReadonlyArray<{
  boolean?: true | undefined
  manifest: string
  scan: string
}> = [
  { manifest: MANIFEST_BUILD_TIMEOUT_KEY, scan: DSI_BUILD_TIMEOUT_KEY },
  {
    boolean: true,
    manifest: 'continueOnResolutionErrors',
    scan: 'dynamicSbomInferenceContinueOnResolutionErrors',
  },
  {
    boolean: true,
    manifest: 'ignoreUnresolved',
    scan: 'dynamicSbomInferenceIgnoreUnresolved',
  },
  {
    boolean: true,
    manifest: 'skipTooling',
    scan: 'dynamicSbomInferenceSkipTooling',
  },
]

// Build options the scan commands read from each build's socket.json.
const SOCKET_JSON_ONLY_FLAGS = ['excludeConfigs', 'includeConfigs', 'verbose']

// `name` as the flag that sets `value`, negated for a false boolean.
function flagFor(name: string, value: unknown, boolean: boolean): string {
  // Undeclared, so meow passes `--ignore-unresolved=false` as a string.
  const negated =
    boolean && (value === false || String(value).toLowerCase() === 'false')
  return `--${negated ? 'no-' : ''}${camelToKebab(name)}`
}

// `socket manifest <tool>` takes these as flags. The scan commands do not
// declare them, so each would take the next argument, which can be the scan
// target, as its value.
export function rejectManifestOnlyFlags(
  flags: Record<string, unknown>,
  command: string,
): void {
  rejectIncludeToolingFlags(flags, 'dynamicSbomInferenceSkipTooling')
  const parts: string[] = []
  for (const { boolean = false, manifest, scan } of RENAMED_FLAGS) {
    const value = flags[manifest]
    if (value !== undefined) {
      parts.push(
        `\`${command}\` takes ${flagFor(scan, value, boolean)}, with --dynamic-sbom-inference, in place of --${camelToKebab(manifest)}.`,
      )
    }
  }
  const given = SOCKET_JSON_ONLY_FLAGS.filter(name => flags[name] !== undefined)
  if (given.length) {
    const them = given.length === 1 ? 'it' : 'them'
    parts.push(
      `\`${command}\` reads ${joinAnd(given.map(name => `--${camelToKebab(name)}`))} from each build's socket.json instead of taking ${them} as ${given.length === 1 ? 'a flag' : 'flags'}. Set ${them} there, for example with \`${DSI_SETUP_COMMAND}\`.`,
    )
  }
  if (parts.length) {
    throw new InputError(parts.join(' '))
  }
}

// The scan commands' spellings of the flags a `socket manifest` command
// declares. It does not declare them, so each would take the next argument,
// which can be the build directory, as its value.
export function rejectScanOnlyFlags(
  flags: Record<string, unknown>,
  command: string,
  declared: MeowFlags,
): void {
  rejectIncludeToolingFlags(flags, 'skipTooling')
  const parts: string[] = []
  for (const { boolean = false, manifest, scan } of RENAMED_FLAGS) {
    const value = flags[scan]
    if (value !== undefined && Object.hasOwn(declared, manifest)) {
      parts.push(
        `\`${command}\` takes ${flagFor(manifest, value, boolean)} in place of --${camelToKebab(scan)}.`,
      )
    }
  }
  if (parts.length) {
    throw new InputError(parts.join(' '))
  }
}
