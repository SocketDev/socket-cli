import { COANA_CLI_WRAPPER_FILENAME } from '../../paths/coana.mts'

export const SEA_COANA_DIRECTORY = 'tools/coana'
export const SEA_COANA_ENTRYPOINT = `${SEA_COANA_DIRECTORY}/${COANA_CLI_WRAPPER_FILENAME}`
export const COANA_CORE_FILES = ['cli.mjs', COANA_CLI_WRAPPER_FILENAME] as const
