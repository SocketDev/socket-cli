import path from 'node:path'

export const COANA_CLI_WRAPPER_FILENAME = 'cli-wrapper.mjs'

export function coanaCliWrapperPath(cliDirectory: string): string {
  return path.join(cliDirectory, COANA_CLI_WRAPPER_FILENAME)
}
