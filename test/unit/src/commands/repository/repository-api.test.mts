import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdRepository } from '../../../../../src/commands/repository/cmd-repository.mts'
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

it('reports an unavailable repository and sets an error exit code', async () => {
  const requests = await run(['view', slug, '--json'], {
    status: 404,
    data: { message: 'Repository unavailable' },
  })
  expect(requests).toMatchObject([{ method: 'GET', path: repository }])
  expect(json()).toMatchObject({ ok: false })
  expect(process.exitCode).not.toBe(0)
})

it('stops before making a request for a repository dry run', async () => {
  const requests = await run(['del', slug, '--dry-run'])
  expect(requests).toEqual([])
  expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
})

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
