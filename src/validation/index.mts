import type { ReachFacts } from '../commands/scan/reach-facts-schema.mts'
import { isRecord } from '../utils/objects.mts'
import type { LegacyConfig } from '../utils/socket-yml/v1.mts'
import type { SocketYml } from '../utils/socket-yml/v2.mts'
import checks from './compiled.mts'

// Compact validators return a verdict and errors. Keep the input on success
// so callers do not need a second check or shared mutable error state.
function validator<T>(check: (typeof checks)[number]) {
  return (input: unknown) => {
    const result = check(input)
    return result.valid ? { valid: true as const, data: input as T } : result
  }
}

const [v1, v2, facts] = checks
export const validateV1 = validator<LegacyConfig>(v1!)
export const validateV2 = validator<SocketYml>(v2!)
const checkFacts = validator<ReachFacts>(facts!)

// Ata collects every error. Stop after the first bad batch so one malformed
// report cannot allocate an error for every component. Keep original indices.
const batchSize = 1024
export function validateFacts(input: unknown) {
  const components =
    isRecord(input) && Object.hasOwn(input, 'components')
      ? input['components']
      : undefined
  if (!Array.isArray(components) || components.length <= batchSize) {
    return checkFacts(input)
  }
  for (let start = 0; start < components.length; start += batchSize) {
    const result = checkFacts({
      components: components.slice(start, start + batchSize),
    })
    if (!result.valid) {
      const first = result.errors[0]
      if (!first || start === 0) {
        return result
      }
      const instancePath = first.instancePath.replace(
        /^\/components\/(\d+)/,
        (_, index) => `/components/${start + Number(index)}`,
      )
      return { valid: false as const, errors: [{ ...first, instancePath }] }
    }
  }
  return { valid: true as const, data: input as ReachFacts }
}
