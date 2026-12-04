import { joinAnd } from '../../utils/arrays.mts'
import { InputError } from '../../utils/errors.mts'
import { camelToKebab } from '../../utils/strings.mts'
import { DSI_SETUP_COMMAND } from '../manifest/run-manifest-facts.mts'
import {
  DSI_BUILD_TIMEOUT_KEY,
  MANIFEST_BUILD_TIMEOUT_KEY,
} from './reachability-flags.mts'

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
  const ignoreUnresolved = flags['ignoreUnresolved']
  if (ignoreUnresolved !== undefined) {
    // Undeclared, so meow passes `--ignore-unresolved=false` as a string.
    const negated =
      ignoreUnresolved === false ||
      String(ignoreUnresolved).toLowerCase() === 'false'
    parts.push(
      `\`${command}\` takes --${negated ? 'no-' : ''}dynamic-sbom-inference-ignore-unresolved, with --dynamic-sbom-inference, in place of --ignore-unresolved.`,
    )
  }
  if (flags[MANIFEST_BUILD_TIMEOUT_KEY] !== undefined) {
    parts.push(
      `\`${command}\` takes --${camelToKebab(DSI_BUILD_TIMEOUT_KEY)}, with --dynamic-sbom-inference, in place of --${camelToKebab(MANIFEST_BUILD_TIMEOUT_KEY)}.`,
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
