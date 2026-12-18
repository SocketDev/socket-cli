import { logger } from '../../utils/logger.mts'

export function isInvalidFactsMarker(
  artifact: { type?: unknown; name?: unknown } | null | undefined,
): boolean {
  return (
    artifact?.type === 'generic' && artifact.name === 'invalid-socket-facts'
  )
}

export function warnInvalidFacts() {
  logger.warn(
    'Socket could not read the uploaded reachability facts. Those facts were left out of the scan. Run `socket scan reach` to make a new facts file, then run the scan again with that file.',
  )
}
