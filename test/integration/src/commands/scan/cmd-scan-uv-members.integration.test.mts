import { once } from 'node:events'
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, it, onTestFinished } from 'vitest'

import constants from '../../../../../src/constants.mts'
import { createLocalhostTls } from '../../../../lib/native/localhost-tls.mts'
import { spawnSocketCli } from '../../../../utils.mts'

it('uploads the selected uv member graph and removes its generated SBOM', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'socket-uv-upload-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const cwd = path.join(directory, 'workspace')
  await cp(
    fileURLToPath(
      new URL(
        '../../../../fixtures/commands/scan/uv-workspace',
        import.meta.url,
      ),
    ),
    cwd,
    { recursive: true },
  )
  const { certPath, tls } = await createLocalhostTls(directory)
  const uploads: Array<{ contentType: string; body: Uint8Array }> = []
  const routes: string[] = []
  const server = createServer(tls, async (request, response) => {
    const route = new URL(request.url ?? '/', 'https://localhost').pathname
    routes.push(route)
    response.setHeader('Content-Type', 'application/json')
    if (request.method === 'GET' && route === '/v0/orgs/team/supported-files') {
      response.end(JSON.stringify({ cdx: { json: { pattern: '*cdx.json' } } }))
    } else if (
      request.method === 'POST' &&
      route === '/v0/orgs/team/full-scans'
    ) {
      const chunks: Buffer[] = []
      for await (const chunk of request) {
        chunks.push(chunk)
      }
      uploads.push({
        contentType: request.headers['content-type'] ?? '',
        body: new Uint8Array(Buffer.concat(chunks)),
      })
      response.end(JSON.stringify({ id: 'uv-scan' }))
    } else {
      response.writeHead(404).end()
    }
  })
  server.listen(0, '127.0.0.1')
  onTestFinished(async () => {
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a local API port')
  }
  const apiBaseUrl = `https://127.0.0.1:${address.port}/v0/`
  const result = await spawnSocketCli(
    constants.binCliPath,
    [
      'scan',
      'create',
      'packages/api',
      '--uv-members',
      '--org',
      'team',
      '--repo',
      'uv-test',
      '--branch',
      'main',
      '--tmp',
      '--no-interactive',
      '--config',
      JSON.stringify({ apiBaseUrl, apiToken: 'fixture-token' }),
    ],
    {
      cwd,
      env: {
        SOCKET_CLI_API_BASE_URL: apiBaseUrl,
        SOCKET_CLI_API_PROXY: '',
        SOCKET_SECURITY_API_PROXY: '',
        HTTP_PROXY: '',
        http_proxy: '',
        HTTPS_PROXY: '',
        https_proxy: '',
        NO_PROXY: '127.0.0.1',
        NODE_EXTRA_CA_CERTS: certPath,
        SSL_CERT_FILE: certPath,
      },
    },
  )

  expect(
    result.code,
    [result.stderr, result.stdout, ...routes].join('\n'),
  ).toBe(0)
  expect(uploads).toHaveLength(1)
  const { body, contentType } = uploads[0]!
  const form = await new Response(body, {
    headers: { 'Content-Type': contentType },
  }).formData()
  const files = [...form].flatMap(([name, value]) =>
    typeof value === 'string' ? [] : [{ name, file: value }],
  )
  expect(files.map(({ file, name }) => [name, file.name])).toEqual([
    ['packages/api/socket-uv-cdx.json', 'socket-uv-cdx.json'],
  ])
  const sbom: {
    bomFormat: string
    metadata: { component: { name: string; 'bom-ref': string } }
    components: Array<{ name: string; 'bom-ref': string }>
    dependencies: Array<{ ref: string; dependsOn: string[] }>
  } = JSON.parse(await files[0]!.file.text())
  expect(sbom.bomFormat).toBe('CycloneDX')
  expect(sbom.metadata.component.name).toBe('workspace-api')
  const shared = sbom.components.find(
    component => component.name === 'workspace-shared',
  )
  expect(shared).toBeDefined()
  expect(
    sbom.dependencies.find(
      dep => dep.ref === sbom.metadata.component['bom-ref'],
    )?.dependsOn,
  ).toContain(shared?.['bom-ref'])
  expect(await readdir(path.join(cwd, 'packages/api'))).not.toContain(
    'socket-uv-cdx.json',
  )
}, 60_000)
