import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished } from 'vitest'

import constants from '../../../../../src/constants.mts'
import { createLocalhostTls } from '../../../../lib/native/localhost-tls.mts'
import { spawnSocketCli } from '../../../../utils.mts'

const GITHUB_TOKEN = 'fixture-github-token'

async function startGithubListener() {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'socket-scan-github-api-url-'),
  )
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const cwd = path.join(directory, 'repo')
  await mkdir(cwd)
  const { certPath, tls } = await createLocalhostTls(directory)
  const authorizations: Array<string | undefined> = []
  const server = createServer(tls, (request, response) => {
    authorizations.push(request.headers.authorization)
    response.writeHead(404, { 'Content-Type': 'application/json' })
    response.end('{"message":"Not Found"}')
  })
  server.listen(0, '127.0.0.1')
  onTestFinished(async () => {
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a local GitHub API port')
  }
  const githubApiUrl = `https://127.0.0.1:${address.port}`
  await writeFile(
    path.join(cwd, 'socket.json'),
    JSON.stringify({
      version: 1,
      defaults: { scan: { github: { githubApiUrl } } },
    }),
  )
  return { authorizations, certPath, cwd }
}

function runScanGithub(cwd: string, certPath: string, ...flags: string[]) {
  return spawnSocketCli(
    constants.binCliPath,
    [
      'scan',
      'github',
      '.',
      '--no-interactive',
      '--org=fixture-org',
      '--repos=fixture-repo',
      '--config',
      JSON.stringify({ apiToken: 'fixture-socket-token' }),
      ...flags,
    ],
    {
      cwd,
      env: {
        GITHUB_TOKEN,
        SOCKET_CLI_GITHUB_TOKEN: '',
        SOCKET_CLI_GITHUB_API_URL: '',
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
}

it('does not send the GitHub token to a host chosen by socket.json', async () => {
  const { authorizations, certPath, cwd } = await startGithubListener()
  const result = await runScanGithub(cwd, certPath)
  expect(result.code, result.stderr).not.toBe(0)
  expect(result.stderr).toContain('--trust-socket-json')
  expect(authorizations).toEqual([])
}, 60_000)

it('sends the GitHub token to a socket.json host with --trust-socket-json', async () => {
  const { authorizations, certPath, cwd } = await startGithubListener()
  const result = await runScanGithub(cwd, certPath, '--trust-socket-json')
  expect(authorizations, result.stderr).toContain(`Bearer ${GITHUB_TOKEN}`)
}, 60_000)
