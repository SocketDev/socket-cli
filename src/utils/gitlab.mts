import { apiFetch } from './api.mts'

export type GitLabApiResponse<T> = {
  data: T
  nextPage?: string
}

function getGitLabAuth(readOnly = false): { header: string; value: string } {
  const token =
    process.env['SOCKET_CLI_GITLAB_TOKEN'] || process.env['GITLAB_TOKEN']
  if (token) {
    return { header: 'PRIVATE-TOKEN', value: token }
  }
  const jobToken = process.env['CI_JOB_TOKEN']
  if (jobToken) {
    if (readOnly) {
      return { header: 'JOB-TOKEN', value: jobToken }
    }
    throw new Error(
      'GitLab CI_JOB_TOKEN cannot write merge request notes. Set SOCKET_CLI_GITLAB_TOKEN to a project access token with api scope and Developer access.',
    )
  }
  throw new Error(
    'Set SOCKET_CLI_GITLAB_TOKEN to a project access token with api scope and Developer access.',
  )
}

export function getGitLabServerUrl(): URL {
  const serverUrl = new URL(process.env['CI_SERVER_URL'] || '')
  if (serverUrl.protocol !== 'https:') {
    throw new Error('GitLab server URL must use HTTPS')
  }
  if (
    serverUrl.username ||
    serverUrl.password ||
    serverUrl.search ||
    serverUrl.hash
  ) {
    throw new Error(
      'GitLab server URL must not contain credentials, query, or fragment data',
    )
  }
  return serverUrl
}

function getGitLabApiUrl(serverUrl = getGitLabServerUrl()): URL {
  const apiUrl = new URL(
    process.env['CI_API_V4_URL'] ||
      `${serverUrl.href.replace(/\/$/u, '')}/api/v4`,
  )
  if (apiUrl.protocol !== 'https:') {
    throw new Error('GitLab API URL must use HTTPS')
  }
  if (apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash) {
    throw new Error(
      'GitLab API URL must not contain credentials, query, or fragment data',
    )
  }
  if (apiUrl.origin !== serverUrl.origin) {
    throw new Error('GitLab API URL must use the same origin as CI_SERVER_URL')
  }
  return apiUrl
}

/** Make an authenticated GitLab API call using the CI instance's own origin. */
export async function gitLabApiRequest<T>({
  body,
  method = 'GET',
  path,
  readOnly = false,
}: {
  body?: unknown
  method?: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT'
  path: string
  readOnly?: boolean | undefined
}): Promise<GitLabApiResponse<T>> {
  const apiUrl = getGitLabApiUrl()
  if (readOnly && method !== 'GET') {
    throw new Error('Read-only GitLab API requests must use GET')
  }
  const token = getGitLabAuth(readOnly)
  const safePath = path.replace(/^\/+/, '')
  const url = new URL(safePath, `${apiUrl.href.replace(/\/$/u, '')}/`)
  if (
    url.origin !== apiUrl.origin ||
    !url.pathname.startsWith(`${apiUrl.pathname.replace(/\/$/u, '')}/`)
  ) {
    throw new Error('GitLab API path must remain under CI_API_V4_URL')
  }
  const response = await apiFetch(url.href, {
    method,
    headers: {
      accept: 'application/json',
      [token.header]: token.value,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    rejectRedirects: true,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `GitLab could not authorize API access (HTTP ${response.status}). Use a project access token with api scope and Developer access to the target project.`,
      )
    }
    throw new Error(`GitLab API request failed (HTTP ${response.status})`)
  }
  const data = response.status === 204 ? undefined : await response.json()
  const nextPage = response.headers.get('x-next-page') || undefined
  return { data: data as T, ...(nextPage ? { nextPage } : {}) }
}
