import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import nock from 'nock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { cmdAnalytics } from '../../../../src/commands/analytics/cmd-analytics.mts'
import { fetchOrgAnalyticsData } from '../../../../src/commands/analytics/fetch-org-analytics.mts'
import { fetchRepoAnalyticsData } from '../../../../src/commands/analytics/fetch-repo-analytics.mts'
import { cmdAuditLog } from '../../../../src/commands/audit-log/cmd-audit-log.mts'
import { fetchAuditLog } from '../../../../src/commands/audit-log/fetch-audit-log.mts'
import { cmdOrganization } from '../../../../src/commands/organization/cmd-organization.mts'
import { fetchDependencies } from '../../../../src/commands/organization/fetch-dependencies.mts'
import { fetchLicensePolicy } from '../../../../src/commands/organization/fetch-license-policy.mts'
import { fetchQuota } from '../../../../src/commands/organization/fetch-quota.mts'
import { fetchSecurityPolicy } from '../../../../src/commands/organization/fetch-security-policy.mts'
import { cmdPackage } from '../../../../src/commands/package/cmd-package.mts'
import { fetchPurlsShallowScore } from '../../../../src/commands/package/fetch-purls-shallow-score.mts'
import { cmdRepositoryDel } from '../../../../src/commands/repository/cmd-repository-del.mts'
import { cmdScan } from '../../../../src/commands/scan/cmd-scan.mts'
import { fetchDeleteOrgFullScan } from '../../../../src/commands/scan/fetch-delete-org-full-scan.mts'
import { fetchOrgFullScanList } from '../../../../src/commands/scan/fetch-list-scans.mts'
import { fetchScanMetadata } from '../../../../src/commands/scan/fetch-scan-metadata.mts'
import { cmdThreatFeed } from '../../../../src/commands/threat-feed/cmd-threat-feed.mts'
import { DRY_RUN_BAILING_NOW } from '../../../../src/constants.mts'
import { resetConfigForTesting } from '../../../../src/utils/config.mts'
import { logger } from '../../../../src/utils/logger.mts'
import { withLoopbackApi } from '../../../utils/loopback-api.mts'

import type { CliSubcommand } from '../../../../src/utils/meow-with-subcommands.mts'
import type { LoopbackReply } from '../../../utils/loopback-api.mts'

const fixture = vi.hoisted(() => ({ apiBaseUrl: '' }))

vi.mock(import('../../../../src/constants.mts'), async original => {
  const actual = await original()
  const { withFixtureApiEnvironment } = await import(
    '../../../utils/loopback-api.mts'
  )
  return {
    ...actual,
    default: withFixtureApiEnvironment(
      actual.default,
      () => fixture.apiBaseUrl,
    ),
  }
})

let exitCode: typeof process.exitCode

beforeEach(() => {
  exitCode = process.exitCode
  process.exitCode = 0
  vi.stubEnv('SOCKET_SEA_BUILD', '')
  vi.spyOn(logger, 'log').mockReturnValue(logger)
  vi.spyOn(logger, 'success').mockReturnValue(logger)
  vi.spyOn(logger, 'fail').mockReturnValue(logger)
})

afterEach(() => {
  nock.cleanAll()
  resetConfigForTesting()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = exitCode
})

function run(
  command: CliSubcommand,
  args: string[],
  ...replies: LoopbackReply[]
) {
  return withLoopbackApi(replies, async baseUrl => {
    fixture.apiBaseUrl = baseUrl
    await command.run(args, import.meta, { parentName: 'socket' })
  })
}

function json() {
  return JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0]))
}

describe('API helpers with an explicitly empty token', () => {
  const disabled = { sdkOpts: { apiToken: '' } }
  const org = 'example'
  const scan = 'scan-1'
  it.each([
    [
      'shallow package scores',
      () => fetchPurlsShallowScore(['pkg:npm/fixture@1.0.0'], disabled),
    ],
    ['organization analytics', () => fetchOrgAnalyticsData(30, disabled)],
    [
      'repository analytics',
      () => fetchRepoAnalyticsData('fixture', 30, disabled),
    ],
    [
      'audit log',
      () =>
        fetchAuditLog(
          {
            logType: 'any',
            orgSlug: org,
            outputKind: 'json',
            page: 1,
            perPage: 10,
          },
          disabled,
        ),
    ],
    [
      'dependencies',
      () => fetchDependencies({ limit: 10, offset: 0 }, disabled),
    ],
    ['license policy', () => fetchLicensePolicy(org, disabled)],
    ['quota', () => fetchQuota(disabled)],
    ['security policy', () => fetchSecurityPolicy(org, disabled)],
    ['scan deletion', () => fetchDeleteOrgFullScan(org, scan, disabled)],
    [
      'scan list',
      () =>
        fetchOrgFullScanList(
          {
            branch: '',
            direction: 'desc',
            from_time: '',
            orgSlug: org,
            page: 1,
            perPage: 10,
            repo: '',
            sort: 'created_at',
          },
          disabled,
        ),
    ],
    ['scan metadata', () => fetchScanMetadata(org, scan, disabled)],
  ] as const)(
    'returns an authentication error for %s',
    async (_name, fetch) => {
      await expect(fetch()).resolves.toMatchObject({
        ok: false,
        message: 'Auth Error',
        cause: expect.stringContaining('socket login'),
      })
    },
  )
})

describe('analytics requests', () => {
  it.each([
    { args: [], url: '/v0/analytics/org/30', subject: 'organization' },
    { args: ['org', '7'], url: '/v0/analytics/org/7', subject: 'organization' },
    { args: ['90'], url: '/v0/analytics/org/90', subject: 'organization' },
    {
      args: ['repo', 'a-repo', '90'],
      url: '/v0/analytics/repo/a-repo/90',
      subject: 'repository',
    },
  ])(
    'requests $url and describes empty data',
    async ({ args, subject, url }) => {
      expect(
        await run(cmdAnalytics, [...args, '--json'], { data: [] }),
      ).toMatchObject([{ method: 'GET', path: url }])
      expect(json()).toMatchObject({
        ok: true,
        data: [],
        message: expect.stringContaining(subject),
      })
    },
  )

  it.each([
    [['repo', '90'], 'second arg should be repo'],
    [['org', '10'], 'must either be 7, 30 or 90'],
  ] as const)(
    'rejects invalid analytics arguments (%#) without calling the API',
    async (args, message) => {
      expect(await run(cmdAnalytics, [...args, '--json'])).toEqual([])
      expect(json()).toMatchObject({
        ok: false,
        data: expect.stringContaining(message),
      })
    },
  )

  it('writes the requested repository analytics to a JSON file', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'socket-analytics-test-'))
    try {
      const file = path.join(root, 'analytics.json')
      const data = [{ total_critical_alerts: 2 }]
      const requests = await run(
        cmdAnalytics,
        ['repo', 'a-repo', '--json', `--file=${file}`],
        { data },
      )
      expect(requests).toMatchObject([
        { method: 'GET', path: '/v0/analytics/repo/a-repo/30' },
      ])
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
        ok: true,
        data,
      })
      expect(logger.log).not.toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('organization requests', () => {
  it.each([
    {
      args: ['quota'],
      endpoint: '/v0/quota',
      data: { quota: 7, maxQuota: 10, nextWindowRefresh: null },
    },
    {
      args: ['policy', 'license'],
      endpoint: '/v0/orgs/example/settings/license-policy',
      data: { license_policy: { MIT: { allowed: true } } },
    },
    {
      args: ['security'],
      endpoint: '/v0/orgs/example/settings/security-policy',
      data: { securityPolicyDefault: 'warn', securityPolicyRules: {} },
    },
  ])('returns $endpoint as JSON', async ({ args, data, endpoint }) => {
    const requests = await run(
      cmdOrganization,
      [...args, '--org=example', '--no-interactive', '--json'],
      { data },
    )
    expect(requests).toMatchObject([{ method: 'GET', path: endpoint }])
    expect(json()).toMatchObject({ ok: true, data })
  })

  it.each(['quota', 'list', 'policy license', 'security', 'dependencies'])(
    'validates %s options before contacting the server',
    async subcommand => {
      const args = [
        ...subcommand.split(' '),
        '--org=example',
        '--no-interactive',
      ]
      expect(
        await run(cmdOrganization, [...args, '--json', '--markdown']),
      ).toEqual([])
      expect(json()).toMatchObject({
        ok: false,
        data: expect.stringMatching(/json.*markdown|markdown.*json/iu),
      })
      expect(process.exitCode).not.toBe(0)
    },
  )

  it.each(['quota', 'list', 'policy license', 'security', 'dependencies'])(
    'previews %s without contacting the server',
    async subcommand => {
      const args = [
        ...subcommand.split(' '),
        '--org=example',
        '--no-interactive',
      ]
      expect(await run(cmdOrganization, [...args, '--dry-run'])).toEqual([])
      expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
      expect(process.exitCode).toBe(0)
    },
  )

  it('rejects an invalid dependency PURL before contacting the server', async () => {
    await expect(
      run(cmdOrganization, ['dependencies', '--purls=not-a-purl', '--json']),
    ).rejects.toThrow(/invalid.*purl/iu)
  })

  it('lists organizations from an API response keyed by organization ID', async () => {
    const organization = {
      id: 'org-1',
      name: 'Example',
      plan: 'free',
      slug: 'example',
    }
    const requests = await run(cmdOrganization, ['list', '--json'], {
      data: { organizations: { 'org-1': organization } },
    })
    expect(requests).toMatchObject([
      { method: 'GET', path: '/v0/organizations' },
    ])
    expect(json()).toMatchObject({
      ok: true,
      data: { organizations: [organization] },
    })
  })

  it.each([true, false])(
    'returns dependency results only when the server confirms the filter (confirmed=%s)',
    async confirmed => {
      const purl = 'pkg:npm/is-number@7.0.0'
      const rows = [{ name: 'is-number', type: 'npm', version: '7.0.0' }]
      const requests = await run(
        cmdOrganization,
        [
          'dependencies',
          '--limit=3',
          '--offset=6',
          '--purls=npm/is-number@7.0.0',
          '--json',
        ],
        {
          data: {
            end: true,
            limit: 3,
            offset: 6,
            rows,
            purlFilters: { valid: confirmed ? [purl] : [], invalid: [] },
          },
        },
      )
      expect(requests).toMatchObject([
        {
          method: 'POST',
          path: '/v0/dependencies/search',
          body: { limit: 3, offset: 6, purls: [purl] },
        },
      ])
      if (confirmed) {
        expect(json()).toMatchObject({ ok: true, data: { rows } })
      } else {
        expect(json()).toMatchObject({
          ok: false,
          message: expect.stringContaining('did not confirm'),
        })
        expect(process.exitCode).not.toBe(0)
      }
    },
  )
})

describe('audit log requests', () => {
  it('rejects a malformed audit event filter before querying the API', async () => {
    await run(cmdAuditLog, ['--org=fixture', 'invalid-1', '--dry-run'])
    expect(logger.fail).toHaveBeenCalledWith(expect.stringContaining('filter'))
  })

  it('returns JSON with the requested event type and page', async () => {
    const event = {
      event_id: 'event-1',
      type: 'DeleteReport',
      created_at: '2026-01-02T03:04:05.000Z',
    }
    const requests = await run(
      cmdAuditLog,
      [
        'deleteReport',
        '--org=example',
        '--no-interactive',
        '--page=2',
        '--per-page=5',
        '--json',
      ],
      { data: { results: [event], nextPage: 3 } },
    )
    expect(requests).toMatchObject([
      {
        method: 'GET',
        path: '/v0/orgs/example/audit-log',
        query: {
          type: 'DeleteReport',
          page: '2',
          per_page: '5',
          outputJson: 'true',
          outputMarkdown: 'false',
        },
      },
    ])
    expect(json()).toMatchObject({
      ok: true,
      data: {
        org: 'example',
        logType: 'DeleteReport',
        page: 2,
        perPage: 5,
        nextPage: 3,
        logs: [event],
      },
    })
    expect(logger.log).toHaveBeenCalledOnce()
  })

  it('returns a single JSON error for an unavailable audit log', async () => {
    const requests = await run(
      cmdAuditLog,
      ['--org=example', '--no-interactive', '--json'],
      { status: 404, data: { message: 'Audit log unavailable' } },
    )
    expect(requests).toMatchObject([
      { method: 'GET', path: '/v0/orgs/example/audit-log' },
    ])
    expect(json()).toMatchObject({ ok: false })
    expect(logger.fail).not.toHaveBeenCalled()
    expect(process.exitCode).not.toBe(0)
  })
})

describe('scan management', () => {
  const scanId = 'scan-1'
  const endpoint = `/v0/orgs/example/full-scans/${scanId}`
  const scope = ['--org=example', '--no-interactive']
  const reportUrl = 'https://reports.example.test/scan-1'
  const data = {
    id: scanId,
    commit_hash: 'test-commit',
    status: 'complete',
    html_report_url: reportUrl,
  }

  it.each([
    ['metadata', 'scan-1'],
    ['diff', 'scan-1', 'scan-2'],
    ['reach', '.'],
  ])('previews %s without contacting the server', async (command, ...args) => {
    expect(
      await run(cmdScan, [command, ...args, '--dry-run', ...scope]),
    ).toEqual([])
    expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
    expect(process.exitCode).toBe(0)
  })

  it.each([
    [['metadata'], 'Scan ID to inspect'],
    [['diff', 'scan-1'], 'Specify two Scan IDs'],
    [['reach', '.', '--output=report.txt'], 'must end with .json'],
  ] as const)(
    'rejects incomplete scan arguments (%#)',
    async (args, message) => {
      expect(await run(cmdScan, [...args, '--json', ...scope])).toEqual([])
      expect(json()).toMatchObject({
        ok: false,
        data: expect.stringContaining(message),
      })
      expect(process.exitCode).not.toBe(0)
    },
  )

  it.each([
    ['meta', [], `\nYou can view this report at: ${reportUrl}\n`],
    [
      'metadata',
      ['--markdown'],
      `\nYou can view this report at: [${reportUrl}](${reportUrl})\n`,
    ],
  ] as const)(
    'prints the report link for %s in the requested format',
    async (command, flags, link) => {
      const requests = await run(
        cmdScan,
        [command, scanId, ...flags, ...scope],
        { data },
      )
      expect(requests).toMatchObject([
        { method: 'GET', path: `${endpoint}/metadata` },
      ])
      expect(logger.log).toHaveBeenCalledWith(link)
      expect(logger.log).toHaveBeenCalledWith('- status:', 'complete')
      expect(logger.log).not.toHaveBeenCalledWith(
        '- commit_hash:',
        expect.anything(),
      )
    },
  )

  it('returns the full scan metadata for JSON consumers', async () => {
    const requests = await run(
      cmdScan,
      ['metadata', scanId, '--json', ...scope],
      { data },
    )
    expect(requests).toMatchObject([
      { method: 'GET', path: `${endpoint}/metadata` },
    ])
    expect(json()).toMatchObject({ ok: true, data })
  })

  it('reports an unavailable scan in text', async () => {
    const requests = await run(cmdScan, ['meta', scanId, ...scope], {
      status: 404,
      data: { message: 'Scan unavailable' },
    })
    expect(requests).toMatchObject([
      { method: 'GET', path: `${endpoint}/metadata` },
    ])
    expect(logger.fail).toHaveBeenCalledWith(
      expect.stringContaining('Scan unavailable'),
    )
    expect(process.exitCode).not.toBe(0)
  })

  it('deletes the requested scan and returns the response in JSON', async () => {
    const requests = await run(cmdScan, ['del', scanId, '--json', ...scope], {
      data: { success: true },
    })
    expect(requests).toMatchObject([{ method: 'DELETE', path: endpoint }])
    expect(json()).toMatchObject({ ok: true, data: { success: true } })
  })

  it('lists scans for a repository and branch with the requested pagination', async () => {
    const payload = { results: [data], nextPage: 3 }
    const requests = await run(
      cmdScan,
      [
        'list',
        'fixture-repo',
        'trunk',
        '--page=2',
        '--per-page=5',
        '--from-time=100',
        '--json',
        ...scope,
      ],
      { data: payload },
    )
    expect(requests).toMatchObject([
      {
        method: 'GET',
        path: '/v0/orgs/example/full-scans',
        query: {
          branch: 'trunk',
          from: '100',
          page: '2',
          per_page: '5',
          repo: 'fixture-repo',
        },
      },
    ])
    expect(json()).toMatchObject({ ok: true, data: payload })
  })

  it('returns a non-streaming JSON scan result', async () => {
    const origin = 'https://api.socket.dev'
    fixture.apiBaseUrl = origin + '/v0/'
    const artifact = { name: 'fixture-lib', type: 'npm', version: '2.0.0' }
    const scan = nock(origin)
      .get(endpoint)
      .query({ cached: 'true' })
      .reply(200, JSON.stringify(artifact) + '\n')
    await cmdScan.run(['view', scanId, '--json', ...scope], import.meta, {
      parentName: 'socket',
    })
    expect(json()).toMatchObject({ ok: true, data: [artifact] })
    expect(scan.isDone()).toBe(true)
  })

  it.each([undefined, '-'])(
    'streams scan results as NDJSON to stdout (%s)',
    async file => {
      const stdout = new PassThrough()
      const chunks: string[] = []
      stdout.setEncoding('utf8')
      stdout.on('data', chunk => chunks.push(String(chunk)))
      const output = vi
        .spyOn(process, 'stdout', 'get')
        .mockReturnValue(stdout as typeof process.stdout)
      const ndjson = [{ name: 'first' }, { name: 'second' }]
      try {
        const requests = await run(
          cmdScan,
          [
            'view',
            scanId,
            ...(file ? [file] : []),
            '--json',
            '--stream',
            ...scope,
          ],
          { ndjson },
        )
        expect(requests).toMatchObject([{ method: 'GET', path: endpoint }])
        expect(chunks.join('')).toBe(
          ndjson.map(row => JSON.stringify(row) + '\n').join(''),
        )
        expect(logger.log).not.toHaveBeenCalled()
        expect(logger.success).not.toHaveBeenCalled()
      } finally {
        output.mockRestore()
        stdout.destroy()
      }
    },
  )

  it('streams to a requested scan file and reports API errors', async ({
    onTestFinished,
  }) => {
    const root = await mkdtemp(path.join(tmpdir(), 'socket-scan-stream-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const file = path.join(root, 'scan.ndjson')
    await run(cmdScan, ['view', scanId, file, '--json', '--stream', ...scope], {
      ndjson: [{ name: 'fixture' }],
    })
    expect(await readFile(file, 'utf8')).toBe('{"name":"fixture"}\n')
    await run(cmdScan, ['view', scanId, '--json', '--stream', ...scope], {
      status: 404,
      data: { message: 'Scan unavailable' },
    })
    expect(process.exitCode).toBe(1)
    expect(logger.fail).toHaveBeenCalledWith(
      expect.stringContaining('Socket API error'),
    )
  })

  it('confirms a text deletion and reports a rejected deletion', async () => {
    await run(cmdScan, ['del', scanId, ...scope], { data: { success: true } })
    expect(logger.success).toHaveBeenCalledWith('Scan deleted successfully')
    await run(cmdScan, ['del', scanId, ...scope], {
      status: 403,
      data: { message: 'Scan deletion forbidden' },
    })
    expect(logger.fail).toHaveBeenCalledWith(
      expect.stringContaining('Scan deletion forbidden'),
    )
    expect(process.exitCode).toBe(1)
  })

  it('rejects deletion without a scan ID and honors dry runs', async () => {
    expect(await run(cmdScan, ['del', '--json', ...scope])).toEqual([])
    expect(json()).toMatchObject({
      ok: false,
      data: expect.stringContaining('Scan ID to delete'),
    })
    process.exitCode = 0
    expect(await run(cmdScan, ['del', scanId, '--dry-run', ...scope])).toEqual(
      [],
    )
    expect(process.exitCode).toBe(0)
  })

  it('previews and imports Python scan defaults through the setup command', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'socket-migrate-scan-test-'))
    try {
      const input = path.join(root, 'settings.toml')
      const output = path.join(root, 'socket.json')
      await writeFile(input, 'repo = "example"\nbranch = "trunk"')
      expect(
        await run(cmdScan, [
          'setup',
          root,
          '--from-python',
          input,
          '--dry-run',
        ]),
      ).toEqual([])
      await expect(readFile(output)).rejects.toHaveProperty('code', 'ENOENT')
      expect(
        await run(cmdScan, ['setup', root, '--from-python', input]),
      ).toEqual([])
      expect(JSON.parse(await readFile(output, 'utf8'))).toMatchObject({
        version: 1,
        defaults: { scan: { create: { repo: 'example', branch: 'trunk' } } },
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('threat feed requests', () => {
  it('passes the package filters and pagination to the API', async () => {
    const origin = 'https://api.socket.dev'
    fixture.apiBaseUrl = origin + '/v0/'
    const data = { results: [], nextPage: null }
    const feed = nock(origin)
      .get('/v0/orgs/example/threat-feed')
      .query({
        direction: 'asc',
        ecosystem: 'npm',
        filter: 'vuln',
        name: 'fixture-lib',
        page_cursor: 'cursor-2',
        per_page: '5',
        version: '2.0',
      })
      .reply(200, data)

    await cmdThreatFeed.run(
      [
        '--eco=npm',
        '--filter=vuln',
        '--pkg=fixture-lib',
        '--version=2.0',
        '--direction=asc',
        '--page=cursor-2',
        '--per-page=5',
        '--org=example',
        '--no-interactive',
        '--json',
      ],
      import.meta,
      { parentName: 'socket' },
    )
    expect(json()).toMatchObject({ ok: true, data })
    expect(feed.isDone()).toBe(true)
  })
})

describe('package score requests', () => {
  const purl = 'pkg:npm/is-number@7.0.0'

  const origin = 'https://socket-score.test'
  const endpoint = `/v0/purl/score/${encodeURIComponent(purl)}`

  it('requests the deep score for the normalized package URL', async () => {
    fixture.apiBaseUrl = `${origin}/v0/`
    const data = { purl, self: { purl }, transitively: { dependencyCount: 0 } }
    const api = nock(origin).get(endpoint).reply(200, data)
    await cmdPackage.run(
      ['deep', 'npm', 'is-number@7.0.0', '--json'],
      import.meta,
      { parentName: 'socket' },
    )
    expect(api.isDone()).toBe(true)
    expect(json()).toMatchObject({ ok: true, data })
  })

  it('preserves the API failure for an unavailable deep score', async () => {
    fixture.apiBaseUrl = `${origin}/v0/`
    const api = nock(origin)
      .get(endpoint)
      .reply(404, { message: 'Package unavailable' })
    await cmdPackage.run(['score', purl, '--json'], import.meta, {
      parentName: 'socket',
    })
    expect(api.isDone()).toBe(true)
    expect(json()).toMatchObject({ ok: false })
    expect(process.exitCode).not.toBe(0)
  })

  it('batches shallow scores for distinct package URLs and includes alerts', async () => {
    const second = 'pkg:pypi/requests@2.32.5'
    const data = [
      { purl, type: 'npm', name: 'is-number', version: '7.0.0' },
      { purl: second, type: 'pypi', name: 'requests', version: '2.32.5' },
    ]
    const requests = await run(
      cmdPackage,
      ['shallow', purl, second, '--json'],
      { ndjson: data },
    )
    expect(requests).toMatchObject([
      {
        method: 'POST',
        path: '/v0/batch',
        query: { alerts: 'true' },
        body: { components: [{ purl }, { purl: second }] },
      },
    ])
    expect(json()).toMatchObject({ ok: true, data })
  })

  it('reports the API refusal when package scores are unavailable', async () => {
    const requests = await run(cmdPackage, ['shallow', purl, '--json'], {
      status: 403,
      data: { message: 'Forbidden' },
    })

    expect(requests).toMatchObject([
      { method: 'POST', body: { components: [{ purl }] } },
    ])
    expect(json()).toMatchObject({ ok: false })
    expect(process.exitCode).not.toBe(0)
  })

  it.each(['score', 'shallow'])(
    'rejects an invalid %s specifier locally',
    async command => {
      expect(
        await run(cmdPackage, [command, 'not-an-ecosystem', '--json']),
      ).toEqual([])
      expect(json()).toMatchObject({ ok: false })
      expect(process.exitCode).toBe(2)
    },
  )
})

it('requires a repository name even on a dry run', async () => {
  await run(cmdRepositoryDel, ['--org=fixture', '--dry-run'])
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('Repository name'),
  )
})
