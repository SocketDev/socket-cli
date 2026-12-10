process.env['SOCKET_CLI_API_TOKEN'] = 'test-token'
process.env['SOCKET_CLI_API_BASE_URL'] = 'https://api.socket.dev/v0/'

import nock from 'nock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchDiffScan } from '../../../../../src/commands/scan/fetch-diff-scan.mts'

const BASE_HOST = 'https://api.socket.dev'

const DIFF_SCAN = {
  diff_scan: {
    id: 'diff-1',
    before_full_scan: { id: 'scan-before' },
    after_full_scan: { id: 'scan-after' },
    html_url: 'https://socket.dev/diff/diff-1',
    artifacts: {
      added: [],
      removed: [],
      replaced: [],
      unchanged: [],
      updated: [],
    },
  },
}

describe('fetchDiffScan', () => {
  beforeEach(() => {
    nock.cleanAll()
    nock.disableNetConnect()
  })

  afterEach(() => {
    nock.cleanAll()
    nock.enableNetConnect()
  })

  it.each(['create', 'poll'])(
    'returns HTTP errors from the %s request',
    async stage => {
      const scope = nock(BASE_HOST)
      const create = scope
        .post('/v0/orgs/test-org/diff-scans/from-ids')
        .query(true)
      if (stage === 'create') {
        create.reply(404)
      } else {
        create.reply(201, { diff_scan: { id: 'diff-1' } })
        scope
          .get('/v0/orgs/test-org/diff-scans/diff-1')
          .query({ cached: 'true' })
          .reply(404)
      }

      expect(
        await fetchDiffScan({
          id1: 'before',
          id2: 'after',
          orgSlug: 'test-org',
        }),
      ).toMatchObject({ ok: false, data: { code: 404 } })
      expect(scope.isDone()).toBe(true)
    },
  )

  it('reports an invalid cached response', async () => {
    nock(BASE_HOST)
      .post('/v0/orgs/test-org/diff-scans/from-ids')
      .query(true)
      .reply(201, { diff_scan: { id: 'diff-1' } })
      .get('/v0/orgs/test-org/diff-scans/diff-1')
      .query({ cached: 'true' })
      .reply(200, '<html>')
    expect(
      await fetchDiffScan({ id1: 'before', id2: 'after', orgSlug: 'test-org' }),
    ).toMatchObject({
      ok: false,
      message: 'Server returned invalid JSON',
      cause: expect.stringContaining('diff-1'),
    })
  })

  it('stops polling when the server is still computing at the deadline', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      nock(BASE_HOST)
        .post('/v0/orgs/test-org/diff-scans/from-ids')
        .query(true)
        .reply(201, { diff_scan: { id: 'diff-1' } })
        .get('/v0/orgs/test-org/diff-scans/diff-1')
        .query({ cached: 'true' })
        .reply(() => {
          vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000)
          return [202, { status: 'processing' }]
        })
      expect(
        await fetchDiffScan({
          id1: 'before',
          id2: 'after',
          orgSlug: 'test-org',
        }),
      ).toMatchObject({
        ok: false,
        message: 'Diff scan results not ready',
        cause: expect.stringContaining('Retry'),
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('creates a diff scan and polls its cached result after 202', async () => {
    nock(BASE_HOST)
      .post('/v0/orgs/test-org/diff-scans/from-ids')
      .query({
        before: 'scan-before',
        after: 'scan-after',
        on_duplicate: 'update',
      })
      .reply(201, { diff_scan: { id: 'diff-1' } })

    nock(BASE_HOST)
      .get('/v0/orgs/test-org/diff-scans/diff-1')
      .query({ cached: 'true' })
      .reply(202, { status: 'processing', id: 'diff-1' })

    nock(BASE_HOST)
      .get('/v0/orgs/test-org/diff-scans/diff-1')
      .query({ cached: 'true' })
      .reply(200, DIFF_SCAN)

    const result = await fetchDiffScan({
      id1: 'scan-before',
      id2: 'scan-after',
      orgSlug: 'test-org',
    })

    expect(result).toEqual({ ok: true, data: DIFF_SCAN })
    expect(nock.isDone()).toBe(true)
  })

  it('uses an existing diff scan when the API detects a duplicate', async () => {
    nock(BASE_HOST)
      .post('/v0/orgs/test-org/diff-scans/from-ids')
      .query({
        before: 'scan-before',
        after: 'scan-after',
        on_duplicate: 'update',
      })
      .reply(200, { diff_scan: { id: 'diff-1' } })

    nock(BASE_HOST)
      .get('/v0/orgs/test-org/diff-scans/diff-1')
      .query({ cached: 'true' })
      .reply(200, DIFF_SCAN)

    const result = await fetchDiffScan({
      id1: 'scan-before',
      id2: 'scan-after',
      orgSlug: 'test-org',
    })

    expect(result).toEqual({ ok: true, data: DIFF_SCAN })
    expect(nock.isDone()).toBe(true)
  })

  it('associates a pull request URL with the diff scan', async () => {
    nock(BASE_HOST)
      .post('/v0/orgs/test-org/diff-scans/from-ids', {
        external_href:
          'https://dev.azure.com/acme/platform/_git/widgets/pullrequest/17',
      })
      .query({
        before: 'scan-before',
        after: 'scan-after',
        on_duplicate: 'update',
      })
      .reply(200, { diff_scan: { id: 'diff-1' } })

    nock(BASE_HOST)
      .get('/v0/orgs/test-org/diff-scans/diff-1')
      .query({ cached: 'true' })
      .reply(200, DIFF_SCAN)

    const result = await fetchDiffScan({
      externalHref:
        'https://dev.azure.com/acme/platform/_git/widgets/pullrequest/17',
      id1: 'scan-before',
      id2: 'scan-after',
      orgSlug: 'test-org',
    })

    expect(result).toEqual({ ok: true, data: DIFF_SCAN })
    expect(nock.isDone()).toBe(true)
  })
})
