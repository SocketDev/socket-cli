import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdRepository } from '../../../../../src/commands/repository/cmd-repository.mts'
import { fetchCreateRepo } from '../../../../../src/commands/repository/fetch-create-repo.mts'
import { fetchDeleteRepo } from '../../../../../src/commands/repository/fetch-delete-repo.mts'
import { fetchListAllRepos } from '../../../../../src/commands/repository/fetch-list-all-repos.mts'
import { fetchListRepos } from '../../../../../src/commands/repository/fetch-list-repos.mts'
import { fetchUpdateRepo } from '../../../../../src/commands/repository/fetch-update-repo.mts'
import { fetchViewRepo } from '../../../../../src/commands/repository/fetch-view-repo.mts'
import { DRY_RUN_BAILING_NOW } from '../../../../../src/constants.mts'
import { resetConfigForTesting } from '../../../../../src/utils/config.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { withLoopbackApi } from '../../../../utils/loopback-api.mts'

import type { LoopbackReply } from '../../../../utils/loopback-api.mts'

const fixture = vi.hoisted(() => ({
  apiBaseUrl: '',
  renderTable: vi.fn((_config: unknown, rows: Array<{ slug: string }>) =>
    rows.map(row => row.slug).join('\n'),
  ),
}))

vi.mock('chalk-table', () => ({ default: fixture.renderTable }))

vi.mock(import('../../../../../src/constants.mts'), async original => {
  const actual = await original()
  const { withFixtureApiEnvironment } = await import(
    '../../../../utils/loopback-api.mts'
  )
  return {
    ...actual,
    default: withFixtureApiEnvironment(
      actual.default,
      () => fixture.apiBaseUrl,
    ),
  }
})

const collection = '/v0/orgs/example/repos'
const slug = 'example-repo'
const repository = `${collection}/${slug}`
const row = {
  id: 'repo-1',
  name: slug,
  slug,
  visibility: 'private',
  default_branch: 'main',
}
let exitCode: typeof process.exitCode

beforeEach(() => {
  exitCode = process.exitCode
  process.exitCode = 0
  vi.spyOn(logger, 'log').mockReturnValue(logger)
  vi.spyOn(logger, 'fail').mockReturnValue(logger)
  vi.spyOn(logger, 'info').mockReturnValue(logger)
  vi.spyOn(logger, 'success').mockReturnValue(logger)
})

afterEach(() => {
  resetConfigForTesting()
  vi.restoreAllMocks()
  process.exitCode = exitCode
})

function run(args: string[], ...replies: LoopbackReply[]) {
  return withLoopbackApi(replies, async baseUrl => {
    fixture.apiBaseUrl = baseUrl
    await cmdRepository.run(
      [...args, '--org=example', '--no-interactive'],
      import.meta,
      { parentName: 'socket' },
    )
  })
}

function json() {
  return JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0]))
}

const disabled = { sdkOpts: { apiToken: '' } }
const editConfig = {
  defaultBranch: 'main',
  description: '',
  homepage: '',
  orgSlug: 'example',
  repoName: slug,
  visibility: 'private',
}

it.each([
  ['create', () => fetchCreateRepo(editConfig, disabled)],
  ['delete', () => fetchDeleteRepo('example', slug, disabled)],
  [
    'list',
    () =>
      fetchListRepos(
        {
          direction: 'desc',
          orgSlug: 'example',
          page: 1,
          perPage: 10,
          sort: 'created_at',
        },
        disabled,
      ),
  ],
  ['list all', () => fetchListAllRepos('example', disabled)],
  ['update', () => fetchUpdateRepo(editConfig, disabled)],
  ['view', () => fetchViewRepo('example', slug, disabled)],
] as const)(
  'returns an authentication error for repository %s with an empty token',
  async (_name, fetch) => {
    await expect(fetch()).resolves.toMatchObject({
      ok: false,
      message: 'Auth Error',
      cause: expect.stringContaining('socket login'),
    })
  },
)

it('stops after 100 requests when the repository API repeats a page', async () => {
  const replies = Array.from({ length: 100 }, () => ({
    data: { results: [], nextPage: 0 },
  }))
  const requests = await withLoopbackApi(replies, async apiBaseUrl => {
    const result = await fetchListAllRepos('example', {
      sdkOpts: { apiBaseUrl, apiToken: 'fixture-token' },
    })
    expect(result).toMatchObject({
      ok: false,
      message: 'Infinite loop detected',
      cause: expect.stringContaining('nextPage=0'),
    })
  })
  expect(requests).toHaveLength(100)
})

it('creates a repository with the requested branch and visibility', async () => {
  const data = { ...row, default_branch: 'trunk', visibility: 'public' }
  const requests = await run(
    [
      'create',
      slug,
      '--default-branch=trunk',
      '--repo-description=Example project',
      '--homepage=https://example.test',
      '--visibility=public',
      '--json',
    ],
    { data },
  )
  expect(requests).toEqual([
    {
      method: 'POST',
      path: collection,
      query: {},
      body: {
        name: slug,
        default_branch: 'trunk',
        description: 'Example project',
        homepage: 'https://example.test',
        visibility: 'public',
      },
    },
  ])
  expect(json()).toMatchObject({ ok: true, data })
})

it('updates a repository and reports the API result', async () => {
  const data = { ...row, default_branch: 'trunk', description: 'Updated' }
  const requests = await run(
    [
      'update',
      slug,
      '--default-branch=trunk',
      '--repo-description=Updated',
      '--homepage=https://example.test',
      '--visibility=private',
      '--json',
    ],
    { data },
  )
  expect(requests).toEqual([
    {
      method: 'POST',
      path: repository,
      query: {},
      body: {
        name: slug,
        orgSlug: 'example',
        default_branch: 'trunk',
        description: 'Updated',
        homepage: 'https://example.test',
        visibility: 'private',
      },
    },
  ])
  expect(json()).toMatchObject({ ok: true, data })
})

it('reads a repository by its slug', async () => {
  const requests = await run(['view', slug, '--json'], { data: row })
  expect(requests).toMatchObject([{ method: 'GET', path: repository }])
  expect(json()).toMatchObject({ ok: true, data: row })
})

it('renders the repository fields for a successful text request', async () => {
  const requests = await run(['view', slug], { data: row })
  expect(requests).toMatchObject([{ method: 'GET', path: repository }])
  expect(fixture.renderTable).toHaveBeenLastCalledWith(
    expect.objectContaining({
      columns: expect.arrayContaining([
        expect.objectContaining({ field: 'default_branch' }),
        expect.objectContaining({ field: 'visibility' }),
      ]),
    }),
    [row],
  )
  expect(logger.log).toHaveBeenCalledWith(slug)
})

it('reports a missing repository in text without rendering a result table', async () => {
  fixture.renderTable.mockClear()
  const requests = await run(['view', slug], {
    status: 404,
    data: { message: 'Repository unavailable' },
  })
  expect(requests).toMatchObject([{ method: 'GET', path: repository }])
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringMatching(/repository/iu),
  )
  expect(fixture.renderTable).not.toHaveBeenCalled()
  expect(process.exitCode).not.toBe(0)
})

it('deletes a repository and reports success with a text request', async () => {
  const requests = await run(['del', slug], { data: { success: true } })
  expect(requests).toMatchObject([{ method: 'DELETE', path: repository }])
  expect(logger.success).toHaveBeenCalledWith(
    expect.stringContaining('deleted successfully'),
  )
})

it('returns a repository deletion error in the requested JSON format', async () => {
  const requests = await run(['del', slug, '--json'], {
    status: 403,
    data: { message: 'Permission denied' },
  })
  expect(requests).toMatchObject([{ method: 'DELETE', path: repository }])
  expect(json()).toMatchObject({ ok: false })
  expect(logger.success).not.toHaveBeenCalled()
  expect(process.exitCode).not.toBe(0)
})

it('requests a specific ordered page and reports the next page', async () => {
  const requests = await run(
    [
      'list',
      '--page=2',
      '--per-page=3',
      '--direction=asc',
      '--sort=name',
      '--json',
    ],
    { data: { results: [row], nextPage: 3 } },
  )
  expect(requests).toMatchObject([
    {
      method: 'GET',
      path: collection,
      query: { sort: 'name', direction: 'asc', page: '2', per_page: '3' },
    },
  ])
  expect(json()).toMatchObject({
    ok: true,
    data: {
      page: 2,
      nextPage: 3,
      sort: 'name',
      direction: 'asc',
      perPage: 3,
      data: { results: [row] },
    },
  })
})

it('follows every next page for --all and returns the combined rows', async () => {
  const another = { ...row, id: 'repo-2', name: 'another', slug: 'another' }
  const requests = await run(
    ['list', '--all', '--direction=asc', '--sort=name', '--json'],
    { data: { results: [row], nextPage: 2 } },
    { data: { results: [another] } },
  )
  const query = { sort: 'name', direction: 'asc', per_page: '100' }
  expect(requests).toMatchObject([
    { method: 'GET', path: collection, query: { ...query, page: '0' } },
    { method: 'GET', path: collection, query: { ...query, page: '2' } },
  ])
  expect(json()).toMatchObject({
    ok: true,
    data: { data: { results: [row, another], nextPage: null } },
  })
})

it('reports that the full repository list is shown after fetching all pages', async () => {
  const requests = await run(
    ['list', '--all'],
    { data: { results: [row], nextPage: 2 } },
    { data: { results: [{ ...row, id: 'repo-2', slug: 'another' }] } },
  )

  expect(requests).toHaveLength(2)
  expect(logger.info).toHaveBeenCalledWith(
    'This should be the entire list available on the server.',
  )
  expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('another'))
})

it('confirms a successful repository update in text', async () => {
  const requests = await run(['update', slug, '--default-branch=trunk'], {
    data: { ...row, default_branch: 'trunk' },
  })

  expect(requests).toMatchObject([{ method: 'POST', path: repository }])
  expect(logger.success).toHaveBeenCalledWith(
    `Repository \`${slug}\` updated successfully`,
  )
})

it('reports an unavailable repository and sets an error exit code', async () => {
  const requests = await run(['view', slug, '--json'], {
    status: 404,
    data: { message: 'Repository unavailable' },
  })
  expect(requests).toMatchObject([{ method: 'GET', path: repository }])
  expect(json()).toMatchObject({ ok: false })
  expect(process.exitCode).not.toBe(0)
})

it.each(['create', 'del', 'update', 'view'])(
  'stops before making a request for a repository %s dry run',
  async command => {
    expect(await run([command, slug, '--dry-run'])).toEqual([])
    expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
    expect(process.exitCode).toBe(0)
  },
)

it.each(['create', 'update', 'view'])(
  'requires a repository name for %s before making an API request',
  async command => {
    expect(await run([command, '--json'])).toEqual([])
    expect(json()).toMatchObject({
      ok: false,
      data: expect.stringMatching(/repository name/iu),
    })
    expect(process.exitCode).not.toBe(0)
  },
)

it('warns when the created repository slug differs from the requested name', async () => {
  const requests = await run(['create', slug], {
    data: { ...row, slug: 'different-slug' },
  })
  expect(requests).toMatchObject([{ method: 'POST', path: collection }])
  expect(logger.success).toHaveBeenCalledWith(
    expect.stringContaining('slug is not the same as name'),
  )
})

it.each([
  [{ nextPage: 3 }, 'more results available on page 3'],
  [{}, 'last page with results'],
] as const)(
  'explains whether the listed page has a successor (%#)',
  async (pagination, message) => {
    const requests = await run(['list', '--page=2'], {
      data: { results: [row], ...pagination },
    })
    expect(requests).toMatchObject([{ method: 'GET', path: collection }])
    expect(fixture.renderTable).toHaveBeenLastCalledWith(expect.anything(), [
      row,
    ])
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining(message))
  },
)

it('reports a later page failure without returning partial results', async () => {
  const requests = await run(
    ['list', '--all', '--json'],
    { data: { results: [row], nextPage: 1 } },
    { status: 404, data: { message: 'Repositories unavailable' } },
  )
  expect(requests).toMatchObject([
    { query: { page: '0' } },
    { query: { page: '1' } },
  ])
  expect(json()).toMatchObject({ ok: false })
  expect(process.exitCode).not.toBe(0)
})

it('rejects an invalid listing direction before sending an API request', async () => {
  const requests = await run(['list', '--direction=sideways', '--json'])
  expect(requests).toEqual([])
  expect(json()).toMatchObject({
    ok: false,
    data: expect.stringContaining('direction'),
  })
})

it.each([
  ['create', 'POST', collection],
  ['update', 'POST', repository],
  ['del', 'DELETE', repository],
] as const)(
  'reports a rejected %s mutation without printing success',
  async (command, method, requestPath) => {
    const requests = await run([command, slug], {
      status: 403,
      data: { message: 'Permission denied' },
    })
    expect(requests).toMatchObject([{ method, path: requestPath }])
    expect(logger.fail).toHaveBeenCalledWith(
      expect.stringContaining('Permission denied'),
    )
    expect(logger.success).not.toHaveBeenCalledWith(
      expect.stringContaining('successfully'),
    )
    expect(process.exitCode).not.toBe(0)
  },
)

it('reports a rejected page request in text output', async () => {
  const requests = await run(['list', '--page=3'], {
    status: 404,
    data: { message: 'Page unavailable' },
  })
  expect(requests).toMatchObject([
    { method: 'GET', path: collection, query: { page: '3' } },
  ])
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Page unavailable'),
  )
  expect(process.exitCode).not.toBe(0)
})
