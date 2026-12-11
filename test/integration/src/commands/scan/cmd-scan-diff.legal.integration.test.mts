import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:https'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import constants from '../../../../../src/constants.mts'
import { createLocalhostTls } from '../../../../lib/native/localhost-tls.mts'
import { spawnSocketCli } from '../../../../utils.mts'

const pkg = {
  id: 'package-id',
  type: 'npm',
  name: 'example',
  version: '1.0.0',
  direct: true,
  alerts: [
    {
      key: 'existing-vulnerability',
      type: 'cve',
      action: 'warn',
      severity: 'high',
      props: { cveId: 'CVE-2025-0001', overview: 'An existing advisory' },
    },
    {
      key: 'ignored-quality-finding',
      type: 'outdatedDependency',
      action: 'ignore',
      category: 'quality',
      props: { title: 'Ignored quality finding' },
    },
    {
      key: 'existing-license-finding',
      type: 'licenseSpdxDisj',
      action: 'warn',
      category: 'licensing',
    },
  ],
  license: 'MIT',
  purl: 'pkg:npm/example@1.0.0',
}
const diff = {
  id: 'diff',
  html_url: 'https://socket.dev/example/diff',
  before_full_scan: { id: 'base' },
  after_full_scan: {
    id: 'head',
    repository_slug: 'demo',
    html_url: 'https://socket.dev/example/head',
  },
  artifacts: {
    added: [],
    updated: [],
    removed: [],
    replaced: [],
    unchanged: [],
  },
}

async function runExport(
  mode: 'socket' | 'fossa',
  cwd: string,
  certificate: Awaited<ReturnType<typeof createLocalhostTls>>,
) {
  const requests: string[] = []
  const { certPath, tls } = certificate
  const api = createServer(tls, (request, response) => {
    const url = new URL(request.url!, 'http://localhost')
    const route = url.pathname.replace(/^\/v0\//, '/')
    requests.push(route)
    let data: unknown
    if (
      route === '/orgs/team/diff-scans/from-ids' &&
      request.method === 'POST'
    ) {
      data = { diff_scan: { id: 'diff' } }
    } else if (route === '/orgs/team/diff-scans/diff') {
      data = { diff_scan: diff }
    } else if (route === '/orgs/team/full-scans/head') {
      data = pkg
    } else if (route === '/orgs/team/purl' && request.method === 'POST') {
      data = {
        ...pkg,
        inputPurl: pkg.purl,
        licenseAttrib: [
          {
            attribText: 'Example attribution',
            attribData: [{ spdxExpr: 'MIT' }],
          },
        ],
      }
    } else if (route === '/orgs/team/export/cdx/head') {
      data = { bomFormat: 'CycloneDX', specVersion: '1.5', components: [] }
    } else {
      response.writeHead(404).end()
      return
    }
    response.setHeader(
      'Content-Type',
      route.endsWith('/purl') || route.endsWith('/full-scans/head')
        ? 'application/x-ndjson'
        : 'application/json',
    )
    response.end(JSON.stringify(data) + '\n')
  })
  try {
    api.listen(0, '127.0.0.1')
    await once(api, 'listening')
    const address = api.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a local API port')
    }
    const url = `https://127.0.0.1:${address.port}/v0/`
    const flags = mode === 'socket' ? ['--legal'] : ['--legal-format', 'fossa']
    const result = await spawnSocketCli(
      constants.binCliPath,
      [
        'scan',
        'diff',
        'base',
        'head',
        '--org',
        'team',
        ...flags,
        '--config',
        JSON.stringify({ apiToken: 'test-token', apiBaseUrl: url }),
      ],
      {
        cwd,
        env: {
          SOCKET_CLI_API_BASE_URL: url,
          NO_PROXY: '127.0.0.1',
          // The SDK also reads these proxy aliases when the CLI proxy is empty.
          SOCKET_CLI_API_PROXY: '',
          SOCKET_SECURITY_API_PROXY: '',
          HTTPS_PROXY: '',
          https_proxy: '',
          HTTP_PROXY: '',
          http_proxy: '',
          NODE_EXTRA_CA_CERTS: certPath,
          SSL_CERT_FILE: certPath,
        },
      },
    )
    expect(
      result.code,
      result.stderr + result.stdout + requests.join('\n'),
    ).toBe(0)
    return requests
  } finally {
    api.closeAllConnections()
    await api[Symbol.asyncDispose]()
  }
}

describe('legal exports from the installed CLI', () => {
  let tlsDirectory: string
  let certificate: Awaited<ReturnType<typeof createLocalhostTls>>
  beforeAll(async () => {
    tlsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'export-api-'))
    certificate = await createLocalhostTls(tlsDirectory)
  }, 60_000)
  afterAll(async () => {
    if (tlsDirectory) {
      await fs.rm(tlsDirectory, { recursive: true, force: true })
    }
  })

  it.each(['socket', 'fossa'] as const)(
    'writes the %s bundle for the head scan',
    async mode => {
      const dir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'socket-legal-export-'),
      )
      try {
        const requests = await runExport(mode, dir, certificate)
        expect(requests).toContain('/orgs/team/full-scans/head')
        const files = (await fs.readdir(dir)).sort()
        if (mode === 'socket') {
          expect(files).toEqual([
            'socket-license.json',
            'socket-report-link.txt',
            'socket-report.json',
            'socket-sbom.json',
            'socket-summary.txt',
          ])
          expect(
            JSON.parse(
              await fs.readFile(path.join(dir, 'socket-report.json'), 'utf8'),
            ),
          ).toMatchObject({
            head_scan_id: 'head',
            decision: 'pass',
            legal_mode: true,
          })
          expect(
            JSON.parse(
              await fs.readFile(path.join(dir, 'socket-sbom.json'), 'utf8'),
            ),
          ).toMatchObject({ bomFormat: 'CycloneDX' })
          expect(
            JSON.parse(
              await fs.readFile(path.join(dir, 'socket-license.json'), 'utf8'),
            ),
          ).toHaveProperty('package-id')
        } else {
          expect(files).toEqual([
            'fossa-analyze.json',
            'fossa-link.txt',
            'fossa-sbom.json',
            'fossa-test.txt',
          ])
          expect(
            JSON.parse(
              await fs.readFile(path.join(dir, 'fossa-analyze.json'), 'utf8'),
            ),
          ).toMatchObject({
            project: { revision: 'head' },
            vulnerability: [
              {
                cve: 'CVE-2025-0001',
                title: 'CVE-2025-0001',
                details: 'An existing advisory',
              },
            ],
            licensing: [{ license: 'MIT', type: 'policy_conflict' }],
            quality: [
              {
                title: 'Ignored quality finding',
                statuses: { active: 0, ignored: 1 },
              },
            ],
          })
          const summary = await fs.readFile(
            path.join(dir, 'fossa-test.txt'),
            'utf8',
          )
          expect(summary).toContain('CVE-2025-0001')
          expect(summary).toContain('licenseSpdxDisj')
          expect(summary).not.toContain('Ignored quality finding')
          expect(
            JSON.parse(
              await fs.readFile(path.join(dir, 'fossa-sbom.json'), 'utf8'),
            ),
          ).toMatchObject({
            directDependencies: [
              {
                package: 'example',
                licenses: [{ name: 'MIT', attribution: 'Example attribution' }],
              },
            ],
          })
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true })
      }
    },
  )
})
