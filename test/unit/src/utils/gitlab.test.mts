import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { apiFetch } from '../../../../src/utils/api.mts'
import { gitLabApiRequest } from '../../../../src/utils/gitlab.mts'

vi.mock('../../../../src/utils/api.mts', () => ({ apiFetch: vi.fn() }))

beforeEach(() => {
  vi.stubEnv('CI_SERVER_URL', 'https://gitlab.example')
  vi.stubEnv('CI_API_V4_URL', undefined)
  vi.stubEnv('SOCKET_CLI_GITLAB_TOKEN', undefined)
  vi.stubEnv('GITLAB_TOKEN', undefined)
  vi.stubEnv('CI_JOB_TOKEN', 'test-job-token')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

it('uses the job token for read-only requests and returns the next page', async () => {
  vi.mocked(apiFetch).mockResolvedValue(
    Response.json([], { headers: { 'x-next-page': '2' } }),
  )
  await expect(
    gitLabApiRequest({ path: 'projects/1', readOnly: true }),
  ).resolves.toEqual({ data: [], nextPage: '2' })
  expect(apiFetch).toHaveBeenCalledWith(
    'https://gitlab.example/api/v4/projects/1',
    expect.objectContaining({
      headers: { accept: 'application/json', 'JOB-TOKEN': 'test-job-token' },
    }),
  )
})

it('rejects a read-only write or a path outside the API before sending a token', async () => {
  await expect(
    gitLabApiRequest({ path: 'projects', readOnly: true, method: 'POST' }),
  ).rejects.toThrow('must use GET')
  await expect(
    gitLabApiRequest({ path: '../elsewhere', readOnly: true }),
  ).rejects.toThrow('must remain under CI_API_V4_URL')
  expect(apiFetch).not.toHaveBeenCalled()
})

it('identifies missing credentials and surfaces unsuccessful HTTP status codes', async () => {
  vi.stubEnv('CI_JOB_TOKEN', undefined)
  await expect(gitLabApiRequest({ path: 'projects' })).rejects.toThrow(
    'Set SOCKET_CLI_GITLAB_TOKEN',
  )
  vi.stubEnv('GITLAB_TOKEN', 'test-project-token')
  vi.mocked(apiFetch).mockResolvedValue(new Response(null, { status: 429 }))
  await expect(gitLabApiRequest({ path: 'projects' })).rejects.toThrow(
    'HTTP 429',
  )
})
