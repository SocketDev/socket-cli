import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:https'
import os from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'

import python from './python/cases.json' with { type: 'json' }
import constants from '../../../src/constants.mts'
import { createLocalhostTls } from '../../lib/native/localhost-tls.mts'
import { spawnSocketCli } from '../../utils.mts'

// Allow Git and the native CLI 20 seconds each to finish on busy Windows runners.
const subprocessTimeoutMs = 20_000
// Give the test 10 more seconds for setup, process exit, and assertions.
const testTimeoutMs = 30_000
const reportUrl = 'https://socket.dev/dashboard/org/team/sbom/head'
const diff = {
  id: 'diff',
  html_url: 'https://socket.dev/example/diff',
  before_full_scan: { id: 'base' },
  after_full_scan: { id: 'head', html_url: reportUrl },
  artifacts: {
    added: [],
    removed: [],
    replaced: [],
    updated: [],
    unchanged: [
      {
        id: 'pkg',
        type: 'npm',
        name: 'example',
        version: '1.0.0',
        alerts: [{ key: 'existing', type: 'criticalCVE', action: 'error' }],
      },
    ],
  },
}

let directory: string
let cwd: string
let sourcePr: Awaited<ReturnType<typeof createSourceOnlyPR>>
let cliController: AbortController
let runningCli: ReturnType<typeof spawnSocketCli> | undefined
let api: ReturnType<typeof createServer>
let apiBaseUrl: string
let certPath: string
const calls: string[] = []
let scenario: (typeof python.cases)[number] | undefined
let requestedBase: string | null
let uploads: string[]

beforeAll(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-parity-'))
  const certificate = await createLocalhostTls(directory)
  certPath = certificate.certPath
  api = createServer(certificate.tls, async (req, res) => {
    const url = new URL(req.url!, 'https://localhost')
    const route = url.pathname.replace(/^\/v0\//u, '/')
    calls.push(`${req.method} ${route}`)
    let body: unknown
    if (req.method === 'POST' && route === '/orgs/team/full-scans') {
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        chunks.push(chunk)
      }
      const form = Buffer.concat(chunks).toString('latin1')
      uploads.push(
        ...Array.from(
          form.matchAll(/filename="([^"]+)"/gu),
          match => match[1]!,
        ),
      )
      body = { id: 'head' }
    } else if (
      req.method === 'POST' &&
      route === '/orgs/team/diff-scans/from-ids' &&
      url.searchParams.get('before') === 'base' &&
      url.searchParams.get('after') === 'head'
    ) {
      requestedBase = url.searchParams.get('before')
      body = { diff_scan: { id: 'diff' } }
    } else if (req.method === 'GET' && route === '/orgs/team/diff-scans/diff') {
      const response = structuredClone(diff)
      const bucket = scenario?.bucket
      if (bucket !== undefined && bucket !== 'unchanged') {
        if (bucket !== null) {
          response.artifacts[bucket] = response.artifacts.unchanged
        }
        response.artifacts.unchanged = []
      }
      body = {
        diff_scan: { ...response, incomplete: scenario?.name === 'incomplete' },
      }
    } else if (req.method === 'GET' && route === '/orgs/team/full-scans') {
      body = { results: [] }
    } else if (req.method === 'GET' && route === '/orgs/team/supported-files') {
      body = { npm: { manifest: { pattern: 'package.json' } } }
    } else {
      res.writeHead(404).end()
      return
    }
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(body))
  })
  api.listen(0, '127.0.0.1')
  await once(api, 'listening')
  const address = api.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a loopback TCP port')
  }
  apiBaseUrl = `https://127.0.0.1:${address.port}/v0/`
  sourcePr = await createSourceOnlyPR(path.join(directory, 'source-only'))
}, 60_000)

beforeEach(async () => {
  cliController = new AbortController()
  runningCli = undefined
  cwd = await fs.mkdtemp(path.join(directory, 'repo-'))
  calls.length = 0
  scenario = undefined
  requestedBase = null
  uploads = []
})
afterEach(async () => {
  // Wait for the native process to release its working directory on Windows.
  cliController.abort()
  await runningCli
  await fs.rm(cwd, { recursive: true, force: true })
})
afterAll(async () => {
  if (api) {
    api.closeAllConnections()
    await api[Symbol.asyncDispose]()
  }
  if (directory) {
    await fs.rm(directory, { recursive: true, force: true })
  }
})

function read(file: string) {
  return fs.readFile(path.join(cwd, file), 'utf8')
}

function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  runningCli = spawnSocketCli(
    constants.binCliPath,
    [
      ...args,
      '--config',
      JSON.stringify({
        apiToken: 'test-token',
        apiBaseUrl,
      }),
    ],
    {
      cwd,
      env: {
        SOCKET_CLI_API_BASE_URL: apiBaseUrl,
        SOCKET_CLI_ORG_SLUG: 'team',
        NO_PROXY: '127.0.0.1',
        SOCKET_CLI_API_PROXY: '',
        SOCKET_SECURITY_API_PROXY: '',
        HTTPS_PROXY: '',
        https_proxy: '',
        HTTP_PROXY: '',
        http_proxy: '',
        NODE_EXTRA_CA_CERTS: certPath,
        SSL_CERT_FILE: certPath,
        ...env,
      },
      signal: cliController.signal,
      timeout: subprocessTimeoutMs,
    },
  )
  return runningCli
}

it('includes the saved comparison and the raw scan in standard JSON', async () => {
  const result = await run([
    'scan',
    'diff',
    'base',
    'head',
    '--org',
    'team',
    '--json',
    '--json-file',
    'report.json',
    '--strict-blocking',
  ])
  expect(result.code, result.stderr + result.stdout).toBe(1)
  const saved = JSON.parse(await read('report.json'))
  const report = JSON.parse(result.stdout)
  expect(report.ok).toBe(true)
  const { data, ...summary } = report
  expect(data.diff_scan.after_full_scan.id).toBe('head')
  expect(saved).toEqual(summary)
  expect(report).toMatchObject({
    decision: 'fail',
    old_scan_id: 'base',
    new_scan_id: 'head',
    new_scan_url: reportUrl,
    new_alerts: [
      {
        key: 'existing',
        package_url: 'https://socket.dev/npm/package/example/overview/1.0.0',
        info_url: 'https://socket.dev/alerts/criticalCVE',
      },
    ],
  })
})

it.each([
  { flags: [], decision: 'pass', code: 0, findings: [] },
  {
    flags: ['--strict-blocking'],
    decision: 'fail',
    code: 1,
    findings: ['existing'],
  },
])(
  'returns $decision and saves the report summary',
  async ({ code, decision, findings, flags }) => {
    const result = await run([
      'scan',
      'diff',
      'base',
      'head',
      '--org',
      'team',
      '--json',
      '--json-file',
      'report.json',
      '--report-link-file',
      'link.txt',
      ...flags,
    ])
    expect(result.code, result.stderr + result.stdout).toBe(code)
    const report = JSON.parse(result.stdout)
    expect(report).toMatchObject({
      schema_version: '1',
      comparison_status: 'complete',
      decision,
      scan_failed: code === 1,
      base_scan_id: 'base',
      head_scan_id: 'head',
    })
    expect(report.new_alerts.map((a: { key: string }) => a.key)).toEqual(
      findings,
    )
    const { data: _rawScan, ...summary } = report
    expect(
      JSON.parse(await fs.readFile(path.join(cwd, 'report.json'), 'utf8')),
    ).toEqual(summary)
    expect(await fs.readFile(path.join(cwd, 'link.txt'), 'utf8')).toBe(
      reportUrl + '\n',
    )
    expect(calls).toEqual([
      'POST /orgs/team/diff-scans/from-ids',
      'GET /orgs/team/diff-scans/diff',
    ])
  },
  testTimeoutMs,
)

async function createManifestPR() {
  await fs.writeFile(path.join(cwd, 'package.json'), '{}')
  await fs.writeFile(path.join(cwd, 'index.js'), 'export default 1\n')
  return prEnv('a'.repeat(40), 'b'.repeat(40))
}

async function createSourceOnlyPR(cwd: string) {
  await fs.mkdir(cwd)
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Example',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=',
        ...args,
      ],
      { cwd, encoding: 'utf8', timeout: subprocessTimeoutMs },
    ).trim()
  git('init', '-q')
  await fs.writeFile(path.join(cwd, 'package.json'), '{}')
  git('add', 'package.json')
  git('commit', '-qm', 'Add manifest')
  const base = git('rev-parse', 'HEAD')
  await fs.writeFile(path.join(cwd, 'index.js'), 'export default 1\n')
  git('add', 'index.js')
  git('commit', '-qm', 'Change source')
  const head = git('rev-parse', 'HEAD')
  return { base, directory: cwd, env: prEnv(base, head) }
}

async function copySourceOnlyPR() {
  await fs.cp(sourcePr.directory, cwd, { recursive: true })
  return sourcePr
}

function prEnv(base: string, head: string) {
  return {
    GITHUB_API_URL: apiBaseUrl,
    SOCKET_CLI_GITHUB_TOKEN: 'test-token',
    GITHUB_REF: 'refs/pull/1/merge',
    GITHUB_REPOSITORY: 'example/project',
    GITHUB_BASE_REF: 'main',
    GITHUB_BASE_SHA: base,
    GITHUB_HEAD_REF: 'source-change',
    GITHUB_SHA: head,
  }
}

it.each(python.cases)(
  'matches Python CLI ' + python.version + ' for $name',
  async entry => {
    scenario = entry
    const skipped = entry.name === 'skip'
    const env = skipped
      ? (await copySourceOnlyPR()).env
      : await createManifestPR()
    const result = await run(
      [
        'ci',
        '--disable-ignore',
        '--json-file',
        'report.json',
        '--report-link-file',
        'link.txt',
        '--save-submitted-files-list',
        'files.json',
        ...(entry.strict ? ['--strict-blocking'] : []),
        ...(skipped ? [] : ['--base-scan-id', 'base']),
      ],
      {
        ...env,
        SOCKET_CLI_GITHUB_TOKEN: '',
        SOCKET_CLI_DISABLE_OVERVIEW_COMMENT: 'true',
        SOCKET_CLI_DISABLE_SECURITY_COMMENT: 'true',
      },
    )
    const { expected } = entry
    expect(
      result.code,
      result.stderr + result.stdout + JSON.stringify(calls),
    ).toBe(expected.code)
    const report = JSON.parse(result.stdout)
    const { data: _rawScan, ...summary } = report
    expect(JSON.parse(await read('report.json'))).toEqual(summary)
    expect(
      report.new_alerts.map((alert: { key: string }) => alert.key),
    ).toEqual(expected.alerts)
    if (entry.bucket === 'removed') {
      // Python omits removed alerts from its JSON. Socket records them separately.
      expect(report.removed_alerts).toMatchObject([{ key: 'existing' }])
    }
    expect(requestedBase).toBe(expected.base)
    if (skipped) {
      // Python falls back to a full scan. Socket CLI avoids that upload.
      expect(report).toMatchObject({
        comparison_status: 'skipped',
        decision: 'not-evaluated',
        repo: 'example/project',
        commit_sha: env.GITHUB_SHA,
      })
      expect(calls).toEqual(['GET /orgs/team/supported-files'])
      await expect(read('files.json')).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(read('link.txt')).rejects.toMatchObject({ code: 'ENOENT' })
      return
    }
    expect(uploads).toEqual(expected.files)
    expect(
      calls.filter(call => call === 'POST /orgs/team/full-scans'),
    ).toHaveLength(1)
    expect(JSON.parse(await read('files.json'))).toEqual({
      files: expected.files,
    })
    expect(report.base_scan_id).toBe(expected.base)
    expect(report.head_scan_id).toBe('head')
    expect(report).toMatchObject({
      old_scan_id: expected.base,
      old_scan_url: null,
      new_scan_id: 'head',
      new_scan_url: reportUrl,
    })
    if (expected.link) {
      expect(report.comparison_status).toBe('complete')
      expect(report.scan_failed).toBe(expected.failed)
      expect((await read('link.txt')).trim()).toBe(expected.link)
    } else {
      expect(report.comparison_status).toBe('incomplete')
      await expect(read('link.txt')).rejects.toMatchObject({ code: 'ENOENT' })
    }
  },
  testTimeoutMs,
)

it(
  'fails on a source-only PR when the chosen base has no scan',
  { timeout: testTimeoutMs },
  async () => {
    const { base, env } = await copySourceOnlyPR()
    const result = await run(['ci', '--base-commit-sha', base], env)
    expect(result.code, result.stderr + result.stdout).toBe(3)
    expect(JSON.parse(result.stdout)).toMatchObject({
      comparison_status: 'incomplete',
      error: { cause: expect.stringContaining(base) },
    })
    expect(calls).toEqual(['GET /orgs/team/full-scans'])
  },
)
