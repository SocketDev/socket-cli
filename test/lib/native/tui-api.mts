import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:https'
import os from 'node:os'
import path from 'node:path'

export interface TuiApiFixture {
  readonly baseUrl: string
  readonly caFile: string
  readonly requests: string[]
  close(): Promise<void>
}

const analytics = [
  [11, 27, 6, 12, 8, 14, 17, 12],
  [14, 34, 9, 18, 12, 16, 22, 15],
  [13, 30, 7, 15, 9, 14, 18, 13],
  [8, 32, 5, 17, 15, 25, 28, 22],
  [10, 23, 8, 12, 10, 18, 24, 18],
  [7, 27, 4, 14, 14, 20, 21, 14],
  [9, 21, 6, 10, 11, 16, 20, 16],
].map((counts, index) => {
  const [
    critical,
    high,
    criticalAdded,
    highAdded,
    criticalPrevented,
    highPrevented,
    mediumPrevented,
    lowPrevented,
  ] = counts
  return {
    id: index + 1,
    created_at: new Date(Date.UTC(2020, 0, index + 1)).toISOString(),
    repository_id: 'fixture-repo',
    organization_id: 'fixture-org',
    repository_name: 'fixture-repo',
    total_critical_alerts: critical,
    total_high_alerts: high,
    total_medium_alerts: index + 6,
    total_low_alerts: index + 9,
    total_critical_added: criticalAdded,
    total_high_added: highAdded,
    total_medium_added: index + 3,
    total_low_added: index + 4,
    total_critical_prevented: criticalPrevented,
    total_high_prevented: highPrevented,
    total_medium_prevented: mediumPrevented,
    total_low_prevented: lowPrevented,
    top_five_alert_types: {
      malware: index + 7,
      vuln: index + 4,
      unmaintained: 2,
      envVars: 1,
    },
  }
})

const audit = {
  results: [
    {
      event_id: 'fixture-event-1',
      created_at: '2024-01-02T03:04:05Z',
      updated_at: '2024-01-02T03:04:05Z',
      country_code: '',
      organization_id: 'fixture-org',
      ip_address: '192.0.2.1',
      payload: { settingKey: 'fixtureSetting' },
      type: 'updateOrganizationSetting',
      user_agent: 'native-tui-fixture',
      user_email: 'fixture@example.invalid',
    },
  ],
  nextPage: '',
}

const threatFeed = {
  results: [
    {
      createdAt: '1990-01-01T00:00:00Z',
      description: 'Local native TUI fixture threat',
      id: 1,
      locationHtmlUrl: 'https://example.invalid/advisory',
      packageHtmlUrl: 'https://example.invalid/package',
      purl: 'pkg:npm/tui-fixture-package@1.2.3',
      removedAt: null,
      threatType: 'mal',
    },
  ],
  nextPage: '',
}

export async function createTuiApiFixture(
  waitForResponse?: Promise<void>,
): Promise<TuiApiFixture> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'socket-tui-api-'))
  const keyPath = path.join(tempDir, 'key.pem')
  const certPath = path.join(tempDir, 'cert.pem')
  const requests: string[] = []
  let server: ReturnType<typeof createServer> | undefined
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
      ],
      { stdio: 'ignore', timeout: 30_000 },
    )
    server = createServer(
      { key: await readFile(keyPath), cert: await readFile(certPath) },
      async (request, response) => {
        const route = request.url ?? ''
        requests.push(route)
        await waitForResponse
        const body = route.startsWith('/orgs/fixture-org/threat-feed')
          ? threatFeed
          : route.startsWith('/analytics/org/')
            ? analytics
            : route.startsWith('/orgs/fixture-org/audit-log')
              ? audit
              : {}
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify(body))
      },
    )
    await new Promise<void>((resolve, reject) => {
      const onListening = () => {
        server?.off('error', onError)
        resolve()
      }
      const onError = (error: Error) => {
        server?.off('listening', onListening)
        reject(error)
      }
      server!.once('listening', onListening)
      server!.once('error', onError)
      server!.listen(0, '127.0.0.1')
    })
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Could not start the local TUI fixture API')
    }
    const activeServer = server
    return {
      baseUrl: `https://127.0.0.1:${address.port}`,
      caFile: certPath,
      requests,
      async close() {
        try {
          await new Promise<void>((resolve, reject) =>
            activeServer.close(error => (error ? reject(error) : resolve())),
          )
        } finally {
          await rm(tempDir, { recursive: true, force: true })
        }
      },
    }
  } catch (error) {
    if (server?.listening) {
      await new Promise<void>(resolve => server!.close(() => resolve()))
    }
    await rm(tempDir, { recursive: true, force: true })
    throw error
  }
}
