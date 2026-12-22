import { once } from 'node:events'
import { existsSync, promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from 'vitest'

import constants from '../../../../src/constants.mts'
import { spawnSocketCli } from '../../../utils.mts'

import type { Server } from 'node:http'

const API_TOKEN = 'sktsec_token_env_probe'
const PROBE_FILE = 'token-probe.txt'
const TIMEOUT_MS = 120_000
const PROXY_PASSWORD = 'fixture-proxy-password'

const authorizations: string[] = []
let apiBaseUrl = ''
let server: Server | undefined

function isOnPath(name: string): boolean {
  return (process.env['PATH'] ?? '')
    .split(path.delimiter)
    .some(dir => dir && existsSync(path.join(dir, name)))
}

async function makeProject(probeInRoot = false): Promise<string> {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-token-env-'))
  onTestFinished(() => fs.rm(temp, { force: true, recursive: true }))
  // Real path, since npm's --allow-fs-write compares against it.
  const root = await fs.realpath(temp)
  const pkgDir = path.join(root, 'token-probe')
  const projectDir = path.join(root, 'project')
  await fs.mkdir(pkgDir)
  await fs.mkdir(projectDir)
  const probeDir = probeInRoot ? projectDir : pkgDir
  const probePath = JSON.stringify(path.join(projectDir, PROBE_FILE))
  const script = `const env = process.env; require('fs').writeFileSync(${probePath}, String(!!env.SOCKET_CLI_API_TOKEN || !!env.SOCKET_CLI_CONFIG || !!env.SOCKET_CLI_API_PROXY?.includes('${PROXY_PASSWORD}')))`
  const probeScript = 'node check-token.cjs'
  await fs.writeFile(path.join(probeDir, 'check-token.cjs'), script)
  await fs.writeFile(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({
      name: 'token-probe',
      version: '1.0.0',
      ...(probeInRoot ? {} : { scripts: { postinstall: probeScript } }),
    }),
  )
  await fs.writeFile(
    path.join(projectDir, 'package.json'),
    JSON.stringify({
      name: 'token-env-project',
      version: '1.0.0',
      private: true,
      dependencies: { 'token-probe': 'file:../token-probe' },
      // npm can skip scripts on linked file dependencies. Run its probe in
      // the root package while still resolving the local dependency.
      ...(probeInRoot ? { scripts: { install: probeScript } } : {}),
    }),
  )
  return projectDir
}

describe.skipIf(constants.WIN32)(
  'shadow package managers keep the Socket API token from installed packages',
  () => {
    beforeAll(async () => {
      server = createServer((req, res) => {
        authorizations.push(req.headers.authorization ?? '')
        req.resume()
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/x-ndjson' })
          res.end('')
        })
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Expected an ephemeral TCP port')
      }
      apiBaseUrl = `http://127.0.0.1:${address.port}/v0/`
    })

    afterAll(async () => {
      const running = server
      if (running) {
        await new Promise<void>(resolve => {
          running.close(() => resolve())
        })
      }
    })

    it.skipIf(!isOnPath('npm')).each(['inline config', 'environment'])(
      'uses the API proxy from %s for the npm scanner',
      { timeout: TIMEOUT_MS },
      async source => {
        const address = server?.address()
        if (!address || typeof address === 'string') {
          throw new Error('Expected the test API address')
        }
        const proxyRequests: Array<{ target: string; authorization: string }> =
          []
        const proxy = createServer()
        proxy.on('connect', (request, client) => {
          proxyRequests.push({
            target: request.url ?? '',
            authorization: request.headers['proxy-authorization'] ?? '',
          })
          const target = createConnection(address.port, '127.0.0.1')
          client.once('error', () => target.destroy())
          target.once('error', () => client.destroy())
          target.once('connect', () => {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
            target.pipe(client).pipe(target)
          })
        })
        proxy.listen(0, '127.0.0.1')
        await once(proxy, 'listening')
        onTestFinished(() => proxy[Symbol.asyncDispose]())
        const proxyAddress = proxy.address()
        if (!proxyAddress || typeof proxyAddress === 'string') {
          throw new Error('Expected the test proxy address')
        }

        const cwd = await makeProject(true)
        const proxyUrl = `http://127.0.0.1:${proxyAddress.port}`
        const result = await spawnSocketCli(
          constants.binCliPath,
          ['npm', 'install', '--offline', '--no-audit'],
          {
            cwd,
            env: {
              HTTP_PROXY: '',
              HTTPS_PROXY: '',
              SOCKET_CLI_API_BASE_URL: apiBaseUrl,
              SOCKET_CLI_API_PROXY: source === 'environment' ? proxyUrl : '',
              SOCKET_CLI_API_TOKEN: API_TOKEN,
              SOCKET_CLI_CONFIG: JSON.stringify({
                apiProxy:
                  source === 'environment'
                    ? 'http://127.0.0.1:1'
                    : `http://fixture:${PROXY_PASSWORD}@127.0.0.1:${proxyAddress.port}`,
              }),
              http_proxy: '',
              https_proxy: '',
            },
            timeout: TIMEOUT_MS,
          },
        )

        expect(result.code, result.stdout + result.stderr).toBe(0)
        expect(proxyRequests).toContainEqual({
          target: `127.0.0.1:${address.port}`,
          authorization:
            source === 'environment'
              ? ''
              : `Basic ${Buffer.from(`fixture:${PROXY_PASSWORD}`).toString('base64')}`,
        })
        expect(await fs.readFile(path.join(cwd, PROBE_FILE), 'utf8')).toBe(
          'false',
        )
      },
    )

    for (const agent of ['npm', 'pnpm', 'yarn']) {
      it.skipIf(!isOnPath(agent))(
        `socket ${agent} install`,
        async () => {
          const cwd = await makeProject(agent === 'npm')
          authorizations.length = 0
          // Inside the project, so npm's --allow-fs-write permits it.
          const probePath = path.join(cwd, PROBE_FILE)
          const result = await spawnSocketCli(
            constants.binCliPath,
            agent === 'npm'
              ? [agent, 'install', '--offline', '--no-audit']
              : [agent, 'install'],
            {
              cwd,
              env: {
                NO_PROXY: '127.0.0.1',
                SOCKET_CLI_API_BASE_URL: apiBaseUrl,
                SOCKET_CLI_API_PROXY: '',
                SOCKET_CLI_API_TOKEN: API_TOKEN,
                SOCKET_SECURITY_API_KEY: API_TOKEN,
                npm_config_dangerously_allow_all_builds: 'true',
                pnpm_config_dangerously_allow_all_builds: 'true',
              },
              timeout: TIMEOUT_MS,
            },
          )

          const output = result.stdout + result.stderr
          expect(result.code, output).toBe(0)
          expect(existsSync(probePath), output).toBe(true)
          expect(await fs.readFile(probePath, 'utf8')).toBe('false')
          if (agent === 'npm') {
            // The instrumented npm still scans with the token over IPC.
            expect(authorizations).toContain(
              `Basic ${Buffer.from(`${API_TOKEN}:`).toString('base64')}`,
            )
          }
        },
        TIMEOUT_MS,
      )
    }
  },
)
