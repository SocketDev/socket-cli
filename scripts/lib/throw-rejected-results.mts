/**
 * @file Reports distinct reasons from a group of settled operations.
 */

import { inspect } from 'node:util'

export function throwRejectedResults(
  results: ReadonlyArray<PromiseSettledResult<unknown>>,
  message: string,
): void {
  let rejected = false
  const reasons = new Map<string, unknown>()
  for (const result of results) {
    if (result.status === 'fulfilled') {
      continue
    }
    rejected = true
    const reason: unknown = result.reason
    if (reason === null || reason === undefined) {
      continue
    }
    let diagnostic: string
    try {
      diagnostic = String(reason).trim()
    } catch {
      diagnostic = inspect(reason, { customInspect: false })
    }
    if (diagnostic && !reasons.has(diagnostic)) {
      reasons.set(diagnostic, reason)
    }
  }
  if (!rejected) {
    return
  }
  if (reasons.size === 0) {
    throw new Error(message)
  }
  if (reasons.size === 1) {
    throw reasons.values().next().value
  }
  throw new AggregateError(
    [...reasons.values()],
    `${message} ${[...reasons.keys()].join('; ')}`,
  )
}
