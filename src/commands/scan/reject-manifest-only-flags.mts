import { joinAnd } from '../../utils/arrays.mts'
import { InputError } from '../../utils/errors.mts'
import { camelToKebab } from '../../utils/strings.mts'
import { DSI_SETUP_COMMAND } from '../manifest/run-manifest-facts.mts'
import {
  DSI_BUILD_TIMEOUT_KEY,
  MANIFEST_BUILD_TIMEOUT_KEY,
} from './reachability-flags.mts'

// Flags the scan commands take under another name, with
// --dynamic-sbom-inference.
const RENAMED_FLAGS: ReadonlyArray<{
  boolean: boolean
  flag: string
  scanFlag: string
}> = [
  {
    boolean: false,
    flag: MANIFEST_BUILD_TIMEOUT_KEY,
    scanFlag: DSI_BUILD_TIMEOUT_KEY,
  },
  {
    boolean: true,
    flag: 'continueOnResolutionErrors',
    scanFlag: 'dynamicSbomInferenceContinueOnResolutionErrors',
  },
  {
    boolean: true,
    flag: 'ignoreUnresolved',
    scanFlag: 'dynamicSbomInferenceIgnoreUnresolved',
  },
]

// Build options the scan commands read from each build's socket.json.
const SOCKET_JSON_ONLY_FLAGS = ['excludeConfigs', 'includeConfigs', 'verbose']

// `socket manifest <tool>` takes these as flags. The scan commands do not
// declare them, so each would take the next argument, which can be the scan
// target, as its value.
export function rejectManifestOnlyFlags(
  flags: Record<string, unknown>,
  command: string,
): void {
  const parts: string[] = []
  for (const { boolean, flag, scanFlag } of RENAMED_FLAGS) {
    const value = flags[flag]
    if (value === undefined) {
      continue
    }
    // Undeclared, so meow passes `--flag=false` as a string.
    const negated =
      boolean && (value === false || String(value).toLowerCase() === 'false')
    parts.push(
      `\`${command}\` takes --${negated ? 'no-' : ''}${camelToKebab(scanFlag)}, with --dynamic-sbom-inference, in place of --${camelToKebab(flag)}.`,
    )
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
