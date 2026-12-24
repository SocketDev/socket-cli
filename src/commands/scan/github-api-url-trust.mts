import { SOCKET_JSON } from '../../constants.mts'

import type { CResult } from '../../types.mts'
import type { SocketJson } from '../../utils/socket-json.mts'

export const DEFAULT_GITHUB_API_URL = 'https://api.github.com'

export type GithubApiUrlSource = 'cli' | 'default' | 'env' | 'socket.json'

function isDefaultGithubApiUrl(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return (
    url.protocol === 'https:' &&
    url.host === 'api.github.com' &&
    !url.username &&
    !url.password &&
    url.pathname === '/' &&
    !url.search &&
    !url.hash
  )
}

/**
 * Pick the GitHub API base URL that receives the GitHub token. A scanned
 * repository controls its own socket.json, so a socket.json host other than
 * api.github.com is refused unless the user passes --trust-socket-json.
 */
export function resolveGithubApiUrl({
  cliValue,
  cwd,
  envValue,
  socketJson,
  trustSocketJson,
}: {
  cliValue: unknown
  cwd: string
  envValue: string | undefined
  socketJson: SocketJson
  trustSocketJson: boolean
}): CResult<{ githubApiUrl: string; source: GithubApiUrlSource }> {
  if (typeof cliValue === 'string' && cliValue.length > 0) {
    return { ok: true, data: { githubApiUrl: cliValue, source: 'cli' } }
  }
  if (envValue) {
    return { ok: true, data: { githubApiUrl: envValue, source: 'env' } }
  }
  const socketJsonValue = socketJson.defaults?.scan?.github?.githubApiUrl
  if (typeof socketJsonValue !== 'string' || socketJsonValue.length === 0) {
    return {
      ok: true,
      data: { githubApiUrl: DEFAULT_GITHUB_API_URL, source: 'default' },
    }
  }
  if (!trustSocketJson && !isDefaultGithubApiUrl(socketJsonValue)) {
    return {
      ok: false,
      message: `Refused a GitHub API URL chosen by ${SOCKET_JSON}`,
      cause: [
        `${SOCKET_JSON} in ${cwd} sets defaults.scan.github.githubApiUrl.`,
        `Without explicit trust, ${SOCKET_JSON} may only use ${DEFAULT_GITHUB_API_URL}.`,
        'The CLI sends your GitHub token to this host, and the scanned repository controls its own socket.json.',
        'Fix: pass --github-api-url on the command line, set SOCKET_CLI_GITHUB_API_URL, or re-run with --trust-socket-json.',
      ].join('\n'),
    }
  }
  return {
    ok: true,
    data: {
      githubApiUrl: trustSocketJson ? socketJsonValue : DEFAULT_GITHUB_API_URL,
      source: 'socket.json',
    },
  }
}
