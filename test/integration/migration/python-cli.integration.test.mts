import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:https'
import os from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'

import constants from '../../../src/constants.mts'
import { createLocalhostTls } from '../../lib/native/localhost-tls.mts'
import { spawnSocketCli } from '../../utils.mts'

const reportUrl = 'https://socket.dev/example/head'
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
let api: ReturnType<typeof createServer>
let apiBaseUrl: string
let certPath: string
const calls: string[] = []

beforeAll(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-parity-'))
  const certificate = await createLocalhostTls(directory)
  certPath = certificate.certPath
  api = createServer(certificate.tls, (req, res) => {
    const url = new URL(req.url!, 'https://localhost')
    const route = url.pathname.replace(/^\/v0\//u, '/')
    calls.push(`${req.method} ${route}`)
    let body: unknown
    if (
      req.method === 'POST' &&
      route === '/orgs/team/diff-scans/from-ids' &&
      url.searchParams.get('before') === 'base' &&
      url.searchParams.get('after') === 'head'
    ) {
      body = { diff_scan: { id: 'diff' } }
    } else if (req.method === 'GET' && route === '/orgs/team/diff-scans/diff') {
      body = { diff_scan: diff }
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
}, 60_000)

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(directory, 'repo-'))
  calls.length = 0
})
afterEach(async () => {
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

function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSocketCli(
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
    },
  )
}

it.each([
  { flags: [], decision: 'pass', code: 0, findings: [] },
  {
    flags: ['--strict-blocking'],
    decision: 'fail',
    code: 1,
    findings: ['existing'],
  },
])(
  'returns $decision and saves the same report it prints',
  async ({ code, decision, findings, flags }) => {
    const result = await run([
      'scan',
      'diff',
      'base',
      'head',
      '--org',
      'team',
      '--json-format',
      'python-v1',
      '--json-file',
      'report.json',
      '--report-link-file',
      'link.txt',
      ...flags,
    ])
    expect(result.code, result.stderr + result.stdout).toBe(code)
    const report = JSON.parse(result.stdout)
    expect(report).toMatchObject({
      schema_version: 'python-v1',
      comparison_status: 'complete',
      decision,
      scan_failed: code === 1,
      base_scan_id: 'base',
      head_scan_id: 'head',
    })
    expect(report.new_alerts.map((a: { key: string }) => a.key)).toEqual(
      findings,
    )
    expect(
      JSON.parse(await fs.readFile(path.join(cwd, 'report.json'), 'utf8')),
    ).toEqual(report)
    expect(await fs.readFile(path.join(cwd, 'link.txt'), 'utf8')).toBe(
      reportUrl + '\n',
    )
    expect(calls).toEqual([
      'POST /orgs/team/diff-scans/from-ids',
      'GET /orgs/team/diff-scans/diff',
    ])
  },
)

async function createSourceOnlyPR() {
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
      { cwd, encoding: 'utf8' },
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
  const env = {
    GITHUB_API_URL: apiBaseUrl,
    SOCKET_CLI_GITHUB_TOKEN: 'test-token',
    GITHUB_REF: 'refs/pull/1/merge',
    GITHUB_REPOSITORY: 'example/project',
    GITHUB_BASE_REF: 'main',
    GITHUB_BASE_SHA: base,
    GITHUB_HEAD_REF: 'source-change',
    GITHUB_SHA: head,
  }
  return { base, env, head }
}

it('skips the scan when a pull request only changes source code', async () => {
  const { env, head } = await createSourceOnlyPR()
  const result = await run(['ci', '--json-format', 'python-v1'], env)
  expect(result.code, result.stderr + result.stdout).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({
    comparison_status: 'skipped',
    decision: 'not-evaluated',
    new_alerts: [],
    repo: 'example/project',
    commit_sha: head,
  })
  expect(calls).toEqual(['GET /orgs/team/supported-files'])
})

it('fails on a source-only PR when the chosen base has no scan', async () => {
  const { base, env } = await createSourceOnlyPR()
  const result = await run(
    ['ci', '--json-format', 'python-v1', '--base-commit-sha', base],
    env,
  )
  expect(result.code, result.stderr + result.stdout).toBe(3)
  expect(JSON.parse(result.stdout)).toMatchObject({
    comparison_status: 'incomplete',
    error: { cause: expect.stringContaining(base) },
  })
  expect(calls).toEqual(['GET /orgs/team/full-scans'])
})
