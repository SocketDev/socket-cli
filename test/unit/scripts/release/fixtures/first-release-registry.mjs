import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'

const registry = 'https://registry.npmjs.org/@socketsecurity%2fsocket-cli-'

childProcess.execFileSync = (command, args) => {
  const url = args.at(-1)
  if (command !== 'curl' || !url?.startsWith(registry)) {
    throw new Error(`Unexpected registry lookup: ${command} ${url}`)
  }

  // Only the first platform is new, so only it needs the first-stage token.
  return url === registry + 'darwin-arm64' ? '404' : '200'
}

// Apply the stub to the named import used by the release script.
syncBuiltinESMExports()
