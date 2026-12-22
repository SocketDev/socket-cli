import { SOCKET_CLI_API_TOKEN_VARIABLES } from '../constants.mts'

// The variables socket-cli reads the API token from, and SOCKET_CLI_CONFIG,
// which can carry one.
const SOCKET_TOKEN_ENV_VARIABLES: ReadonlySet<string> = new Set([
  ...SOCKET_CLI_API_TOKEN_VARIABLES,
  'SOCKET_CLI_CONFIG',
])

export function isSocketTokenEnvVariable(name: string): boolean {
  return SOCKET_TOKEN_ENV_VARIABLES.has(name.toUpperCase())
}

/**
 * A copy of `env` that removes the Socket API token variables, for tools that
 * run third-party code. Our `spawn` merges `process.env` under the env it is
 * given, so they are set to `undefined`, which Node drops.
 */
export function withoutSocketTokens(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env }
  for (const name of [...Object.keys(out), ...Object.keys(process.env)]) {
    if (isSocketTokenEnvVariable(name)) {
      out[name] = undefined
    }
  }
  return out
}
