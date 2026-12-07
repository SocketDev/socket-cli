process.env['SOCKET_CLI_API_TOKEN'] = 'test-token'
process.env['SOCKET_CLI_API_BASE_URL'] = 'https://api.socket.dev/v0/'

import nock from 'nock'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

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
