process.env['SOCKET_CLI_API_TOKEN'] = 'test-token'
process.env['SOCKET_CLI_API_BASE_URL'] = 'https://api.socket.dev/v0/'

import nock from 'nock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchDiffScan } from '../../../../../src/commands/scan/fetch-diff-scan.mts'
import { mapDiffScanToPythonJson } from '../../../../../src/commands/scan/python-diff-json.mts'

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
  })

  afterEach(() => {
    nock.cleanAll()
  })

  it.each(['create', 'poll'])(
    'returns HTTP errors from the %s request',
    async stage => {
      const scope = nock(BASE_HOST)
      const create = scope
        .post('/v0/orgs/test-org/diff-scans/from-ids')
        .query(true)
      if (stage === 'create') {
        create.reply(401)
      } else {
        create.reply(201, { diff_scan: { id: 'diff-1' } })
        scope
          .get('/v0/orgs/test-org/diff-scans/diff-1')
          .query({ cached: 'true' })
          .reply(401)
      }

      expect(
        await fetchDiffScan({
          id1: 'before',
          id2: 'after',
          orgSlug: 'test-org',
        }),
      ).toMatchObject({ ok: false, data: { code: 401 } })
      expect(scope.isDone()).toBe(true)
    },
  )

  it.each(['missing', 'forbidden', 'no content'])(
    'uses the legacy comparison when a persisted diff is %s',
    async reason => {
      const scope = nock(BASE_HOST)
      const create = scope
        .post('/v0/orgs/test-org/diff-scans/from-ids')
        .query(true)
      if (reason === 'no content') {
        create.reply(201, { diff_scan: { id: 'diff-1' } })
        scope
          .get('/v0/orgs/test-org/diff-scans/diff-1')
          .query({ cached: 'true' })
          .reply(204)
      } else {
        create.reply(reason === 'missing' ? 404 : 403)
      }
      const legacyQuery = {
        before: 'scan-after',
        after: 'scan-before',
        include_license_details: 'false',
      }
      if (reason === 'missing') {
        scope
          .get('/v0/orgs/test-org/full-scans/diff')
          .query(legacyQuery)
          .reply(202, { status: 'processing' })
      }
      scope
        .get('/v0/orgs/test-org/full-scans/diff')
        .query(legacyQuery)
        .reply(200, {
          before: DIFF_SCAN.diff_scan.before_full_scan,
          after: DIFF_SCAN.diff_scan.after_full_scan,
          diff_report_url: 'https://socket.dev/legacy-report',
          artifacts: DIFF_SCAN.diff_scan.artifacts,
        })

      const result = await fetchDiffScan({
        id1: 'scan-before',
        id2: 'scan-after',
        orgSlug: 'test-org',
      })
      expect(result).toMatchObject({
        ok: true,
        data: { diff_scan: { source: 'legacy' } },
      })
      expect(mapDiffScanToPythonJson(result)).toMatchObject({
        comparison_status: 'complete',
        diff_scan_id: null,
        diff_url: 'https://socket.dev/legacy-report',
      })
      expect(scope.isDone()).toBe(true)
    },
  )

  it('returns an incomplete creation result without polling the comparison', async () => {
    const incomplete = { diff_scan: { id: 'diff-1', incomplete: true } }
    const scope = nock(BASE_HOST)
      .post('/v0/orgs/test-org/diff-scans/from-ids')
      .query(true)
      .reply(201, incomplete)

    await expect(
      fetchDiffScan({ id1: 'before', id2: 'after', orgSlug: 'test-org' }),
    ).resolves.toEqual({ ok: true, data: incomplete })
    expect(scope.isDone()).toBe(true)
  })

  it.each([
    [401, '', { data: { code: 401 } }],
    [200, 'invalid JSON', { message: 'Server returned invalid JSON' }],
  ] as const)(
    'preserves an error from the legacy comparison (status %s)',
    async (status, body, expected) => {
      const scope = nock(BASE_HOST)
        .post('/v0/orgs/test-org/diff-scans/from-ids')
        .query(true)
        .reply(404)
        .get('/v0/orgs/test-org/full-scans/diff')
        .query({
          before: 'after',
          after: 'before',
          include_license_details: 'false',
        })
        .reply(status, body)

      await expect(
        fetchDiffScan({ id1: 'before', id2: 'after', orgSlug: 'test-org' }),
      ).resolves.toMatchObject({ ok: false, ...expected })
      expect(scope.isDone()).toBe(true)
    },
  )

  it.each([
    { incomplete: true },
    { diff_scan: { ...DIFF_SCAN.diff_scan, incomplete: true } },
    { diff_scan: { ...DIFF_SCAN.diff_scan, artifacts: { added: [null] } } },
  ])(
    'keeps incomplete comparisons on the persisted endpoint',
    async response => {
      let fallbackRequested = false
      nock(BASE_HOST)
        .post('/v0/orgs/test-org/diff-scans/from-ids')
        .query(true)
        .reply(201, { diff_scan: { id: 'diff-1' } })
        .get('/v0/orgs/test-org/diff-scans/diff-1')
        .query({ cached: 'true' })
        .reply(200, response)
        .get('/v0/orgs/test-org/full-scans/diff')
        .query(true)
        .reply(() => {
          fallbackRequested = true
          return [500]
        })
      const result = await fetchDiffScan({
        id1: 'before',
        id2: 'after',
        orgSlug: 'test-org',
      })
      expect(mapDiffScanToPythonJson(result)).toMatchObject({
        comparison_status: 'incomplete',
        decision: 'unknown',
      })
      expect(fallbackRequested).toBe(false)
    },
  )

  it('does not mark a legacy comparison clean when artifacts are missing', async () => {
    nock(BASE_HOST)
      .post('/v0/orgs/test-org/diff-scans/from-ids')
      .query(true)
      .reply(404)
      .get('/v0/orgs/test-org/full-scans/diff')
      .query(true)
      .reply(200, {
        before: DIFF_SCAN.diff_scan.before_full_scan,
        after: DIFF_SCAN.diff_scan.after_full_scan,
        artifacts: { ...DIFF_SCAN.diff_scan.artifacts, unchanged: null },
      })
    const result = await fetchDiffScan({
      id1: 'scan-before',
      id2: 'scan-after',
      orgSlug: 'test-org',
    })
    expect(mapDiffScanToPythonJson(result)).toMatchObject({
      comparison_status: 'incomplete',
      incomplete_fields: ['diff_scan.artifacts.unchanged'],
    })
  })

  it.each([
    { id: 'another-diff' },
    { before_full_scan: { id: 'other-base' } },
    {
      after_full_scan: {
        id: 'other-head',
        html_url: 'https://example.org/wrong',
      },
    },
  ])('rejects a comparison for the wrong IDs %j', async overrides => {
    nock(BASE_HOST)
      .post('/v0/orgs/test-org/diff-scans/from-ids')
      .query(true)
      .reply(201, { diff_scan: { id: 'diff-1' } })
      .get('/v0/orgs/test-org/diff-scans/diff-1')
      .query(true)
      .reply(200, { diff_scan: { ...DIFF_SCAN.diff_scan, ...overrides } })
    const result = await fetchDiffScan({
      id1: 'scan-before',
      id2: 'scan-after',
      orgSlug: 'test-org',
    })
    expect(result.ok).toBe(false)
    expect(mapDiffScanToPythonJson(result)).toMatchObject({
      decision: 'unknown',
      report_url: null,
      diff_url: null,
    })
  })

  it('keeps the comparison ID from creation when polling omits it', async () => {
    nock(BASE_HOST)
      .post('/v0/orgs/test-org/diff-scans/from-ids')
      .query(true)
      .reply(201, { diff_scan: { id: 'diff-1' } })
      .get('/v0/orgs/test-org/diff-scans/diff-1')
      .query(true)
      .reply(200, { diff_scan: { ...DIFF_SCAN.diff_scan, id: undefined } })
    const result = await fetchDiffScan({
      id1: 'scan-before',
      id2: 'scan-after',
      orgSlug: 'test-org',
    })
    expect(result).toEqual({ ok: true, data: DIFF_SCAN })
  })

  it('only restores links for matching IDs when a poll omits them', async () => {
    const url = 'https://reports.example.org/new?x=1#details'
    nock(BASE_HOST)
      .post('/v0/orgs/test-org/diff-scans/from-ids')
      .query(true)
      .reply(201, {
        diff_scan: {
          id: 'diff-1',
          html_url: 'https://reports.example.org/diff',
          after_full_scan: { id: 'scan-after', html_url: url },
          before_full_scan: {
            id: 'wrong',
            html_url: 'https://reports.example.org/wrong',
          },
        },
      })
      .get('/v0/orgs/test-org/diff-scans/diff-1')
      .query(true)
      .reply(200, { diff_scan: { ...DIFF_SCAN.diff_scan, html_url: null } })
    const result = await fetchDiffScan({
      id1: 'scan-before',
      id2: 'scan-after',
      orgSlug: 'test-org',
    })
    expect(result).toMatchObject({
      ok: true,
      data: {
        diff_scan: {
          html_url: 'https://reports.example.org/diff',
          after_full_scan: { html_url: url },
        },
      },
    })
    expect(JSON.stringify(result)).not.toContain('wrong')
  })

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

  it('drops invalid facts markers and keeps real packages in a diff', async () => {
    const marker = {
      type: 'generic',
      name: 'invalid-socket-facts',
      version: '2.0.0',
    }
    const pkg = { type: 'npm', name: 'invalid-socket-facts', version: '1.0.0' }
    nock(BASE_HOST)
      .post('/v0/orgs/test-org/diff-scans/from-ids')
      .query(true)
      .reply(200, {
        ...DIFF_SCAN,
        diff_scan: {
          ...DIFF_SCAN.diff_scan,
          id: undefined,
          artifacts: {
            ...DIFF_SCAN.diff_scan.artifacts,
            added: [marker, pkg],
            unchanged: [marker],
          },
        },
      })

    expect(
      await fetchDiffScan({
        id1: 'scan-before',
        id2: 'scan-after',
        orgSlug: 'test-org',
      }),
    ).toMatchObject({
      ok: true,
      data: { diff_scan: { artifacts: { added: [pkg], unchanged: [] } } },
    })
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

  it.each([408, 502, 503, 504, 'ECONNRESET'])(
    'retries a transient polling failure (%s)',
    async failure => {
      const scope = nock(BASE_HOST)
        .post('/v0/orgs/test-org/diff-scans/from-ids')
        .query(true)
        .reply(201, { diff_scan: { id: 'diff-1' } })
      const failureResponse = scope
        .get('/v0/orgs/test-org/diff-scans/diff-1')
        .query({ cached: 'true' })
      if (typeof failure === 'number') {
        failureResponse.reply(failure)
      } else {
        failureResponse.replyWithError('connection reset')
      }
      scope
        .get('/v0/orgs/test-org/diff-scans/diff-1')
        .query({ cached: 'true' })
        .reply(200, DIFF_SCAN)

      expect(
        await fetchDiffScan({
          id1: 'scan-before',
          id2: 'scan-after',
          orgSlug: 'test-org',
        }),
      ).toEqual({
        ok: true,
        data: DIFF_SCAN,
      })
      expect(scope.isDone()).toBe(true)
    },
  )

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
