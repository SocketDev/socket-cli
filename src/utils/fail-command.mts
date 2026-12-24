import { logger } from './logger.mts'

/** Report a command failure and let cleanup run before the CLI exits. */
export function failCommand(message: string): void {
  process.exitCode = 1
  logger.fail(message)
}
