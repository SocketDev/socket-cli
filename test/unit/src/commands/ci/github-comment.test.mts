import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { json } from 'node:stream/consumers'

import { describe, expect, it, vi } from 'vitest'

import { cmdCI } from '../../../../../src/commands/ci/cmd-ci.mts'
import { getScanCommentMarkers } from '../../../../../src/commands/ci/comment-markers.mts'
import { filterGithubFindings } from '../../../../../src/commands/ci/filter-github-findings.mts'
import {
  githubIgnoreEvent,
  handleGithubComment,
} from '../../../../../src/commands/ci/handle-github-comment.mts'
import constants from '../../../../../src/constants.mts'
import { setCiExitCodePolicy } from '../../../../../src/utils/ci-exit-code.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { spawnSocketCli } from '../../../../utils.mts'

const testEnv = vi.hoisted(() => ({
  githubApiUrl: '',
  githubToken: 'synthetic',
}))

vi.mock(import('../../../../../src/constants.mts'), async original => {
  const actual = await original()
  return {
    ...actual,
    default: new Proxy(actual.default, {
      get(target, key, receiver) {
        if (key === 'ENV' && testEnv.githubApiUrl) {
          return {
            ...target.ENV,
            GITHUB_API_URL: testEnv.githubApiUrl,
            SOCKET_CLI_GITHUB_TOKEN: testEnv.githubToken,
          }
        }
        return Reflect.get(target, key, receiver)
      },
    }),
  }
})

const repository = 'example/project'
const reply = {
  id: 11,
  body: '@SocketSecurity ignore npm/@scope/pkg@*',
  user: { id: 4, login: 'reviewer' },
}
const event = {
  action: 'created',
  repository: { full_name: repository },
  issue: { number: 42, pull_request: {} },
  sender: reply.user,
  comment: reply,
}
const marker = getScanCommentMarkers().security
const report = '[View full report](https://socket.dev/report)'
const row = `<tr>
<td><details open><summary>Alert</summary>
<blockquote>
<p>
    <code>@SocketSecurity ignore npm/@scope/pkg@1</code>. You can
    also ignore all packages with <code>@SocketSecurity ignore-all</code>.
</p>
</blockquote>
</details></td>
<td valign="top" nowrap><strong>Block</strong></td>
</tr>`
const required = `<tr>
<td><details><summary>Required</summary>
<blockquote>
<p><em>No exceptions.</em> This rule can't be ignored.</p>
</blockquote>
</details></td>
</tr>`
const table = (rows: string) =>
  `<table>\n<tbody>\n${rows}\n</tbody>\n</table>\n${report}`
const all = [{ ignoreAll: true }]

describe('GitHub PR replies', () => {
  it.each([
    { action: 'edited' },
    { action: 'deleted' },
    { repository: { full_name: 'other/repo' } },
    { issue: { number: 42 } },
    { comment: { ...reply, body: 'Thanks!' } },
    { comment: { ...reply, id: -1 } },
  ])('skips unrelated events %j', patch => {
    expect(
      githubIgnoreEvent({ ...event, ...patch }, repository),
    ).toBeUndefined()
  })

  it('keeps protected rows even for ignore-all', () => {
    expect(filterGithubFindings(table(row + '\n' + required), all)).toBe(
      table(required),
    )
  })

  it('keeps the report link after the last row is gone', () => {
    expect(filterGithubFindings(table(row), all)).toBe(
      'No more alerts to show in this comment.\n\n' + report,
    )
  })

  it('keeps other versions, ecosystems, and incomplete rows', () => {
    const body = table(row)
    for (const [packageName, version] of [
      ['npm/@scope/pkg', '2'],
      ['pypi/@scope/pkg', '1'],
    ]) {
      expect(
        filterGithubFindings(body, [
          { ignoreAll: false, packageName, version },
        ]),
      ).toBe(body)
    }
    const partial = table(row + '\n<tr>')
    expect(filterGithubFindings(partial, all)).toBe(partial)
  })

  it('preserves the comment if its findings have incomplete row boundaries', () => {
    const body = table('<tr>\n' + row)
    expect(filterGithubFindings(body, all)).toBe(body)
  })

  it('keeps a row that has no dismissal instructions', () => {
    const noInstructions = '<tr>\n<td>Policy finding</td>\n</tr>'
    expect(filterGithubFindings(table(row + '\n' + noInstructions), all)).toBe(
      table(noInstructions),
    )
  })

  it('keeps a row when its package command omits the version', () => {
    const malformed = row.replace('npm/@scope/pkg@1', 'npm/@scope/pkg@')
    expect(filterGithubFindings(table(row + '\n' + malformed), all)).toBe(
      table(malformed),
    )
  })

  it('keeps legacy groups even if one row offers an ignore command', () => {
    const legacy = table(
      [
        '<!-- start-socket-alert-package:npm/@scope/pkg@1 -->',
        row,
        required,
        '<!-- end-socket-alert-package:npm/@scope/pkg@1 -->',
      ].join('\n'),
    )
    expect(filterGithubFindings(legacy, all)).toBe(legacy)
    expect(
      filterGithubFindings(legacy, [
        { ignoreAll: false, packageName: 'npm/@scope/pkg', version: '*' },
      ]),
    ).toBe(legacy)
  })

  it('keeps the link to rows that did not fit', () => {
    const more = '<tr>\n<td colspan="3">See more rows</td>'
    expect(filterGithubFindings(table(row + '\n' + more), all)).toBe(
      table(more),
    )
  })

  it.each(['process', 'source'])(
    'only edits the bot comment for a live, authorized reply and then reacts (%s)',
    async mode => {
      const previousExitCode = process.exitCode
      const directory = await mkdtemp(path.join(tmpdir(), 'socket-reply-'))
      const eventPath = path.join(directory, 'event.json')
      const findings = {
        id: 9,
        body: marker + '\n' + table(row + '\n' + required),
        user: { login: 'github-actions[bot]' },
      }
      const spoof = { ...findings, id: 7, user: reply.user }
      let permission = 'read'
      let current = reply
      let latest = findings
      const writes: unknown[] = []
      let revision = '"first"'
      let visibleFindings = findings
      let exposeFindings = true
      let patchStatus = 200
      const server = createServer(async (request, response) => {
        response.setHeader('Content-Type', 'application/json')
        const route = request.url?.split('?')[0]
        if (request.method !== 'GET') {
          if (
            request.method === 'PATCH' &&
            request.headers['if-match'] !== revision
          ) {
            response.writeHead(412).end('{}')
            return
          }
          if (request.method === 'PATCH' && patchStatus !== 200) {
            response.writeHead(patchStatus).end('{}')
            return
          }
          writes.push([request.method, route, await json(request)])
          response.end('{}')
        } else if (route === '/repos/example/project/issues/42/comments') {
          response.end(
            JSON.stringify(
              exposeFindings ? [spoof, visibleFindings, current] : [current],
            ),
          )
        } else if (
          route === '/repos/example/project/collaborators/reviewer/permission'
        ) {
          response.end(JSON.stringify({ permission }))
        } else if (route === '/repos/example/project/issues/comments/9') {
          response.setHeader('ETag', '"first"')
          response.end(JSON.stringify(latest))
        } else if (
          route === '/repos/example/project/issues/comments/11/reactions'
        ) {
          response.end('[]')
        } else {
          response.writeHead(404).end('{}')
        }
      })
      try {
        await writeFile(eventPath, JSON.stringify(event))
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')
        const address = server.address()
        if (!address || typeof address === 'string') {
          throw new Error('Expected TCP address')
        }
        const env = {
          GITHUB_API_URL: `http://127.0.0.1:${address.port}`,
          GITHUB_REPOSITORY: repository,
          GITHUB_EVENT_NAME: 'issue_comment',
          GITHUB_EVENT_PATH: eventPath,
          SOCKET_CLI_GITHUB_TOKEN: 'synthetic',
        }
        if (mode === 'source') {
          testEnv.githubApiUrl = env.GITHUB_API_URL
          for (const [key, value] of Object.entries(env)) {
            vi.stubEnv(key, value)
          }
        }
        const run = async (...flags: string[]) => {
          const expectedCode =
            revision === '"first"' && patchStatus === 200 ? 0 : 3
          if (mode === 'source') {
            process.exitCode = 0
            await cmdCI.run(flags, import.meta, { parentName: 'socket' })
            expect(process.exitCode).toBe(expectedCode)
          } else {
            const result = await spawnSocketCli(
              constants.binCliPath,
              ['ci', ...flags],
              { cwd: directory, env },
            )
            expect(result.code, result.stderr).toBe(expectedCode)
          }
        }
        await run()
        permission = 'write'
        await run('--disable-ignore')
        current = { ...reply, body: '@SocketSecurity ignore-all' }
        await run()
        current = reply
        latest = { ...findings, body: 'New scan' }
        await run()
        expect(writes).toEqual([])
        latest = findings
        revision = '"other-reply"'
        await run()
        expect(writes).toEqual([])
        revision = '"first"'
        if (mode === 'source') {
          exposeFindings = false
          await run()
          exposeFindings = true
          visibleFindings = { ...findings, body: marker }
          await run()
          visibleFindings = {
            ...findings,
            body: marker + '\n' + table(required),
          }
          await run()
          visibleFindings = findings
          expect(writes).toEqual([])
          patchStatus = 422
          await run()
          expect(writes).toEqual([])
          patchStatus = 200
        }
        await run('--ignore-authorization', 'strict')
        expect(writes).toEqual([
          [
            'PATCH',
            '/repos/example/project/issues/comments/9',
            { body: marker + '\n' + table(required) },
          ],
          [
            'POST',
            '/repos/example/project/issues/comments/11/reactions',
            { content: '+1' },
          ],
        ])
      } finally {
        testEnv.githubApiUrl = ''
        vi.unstubAllEnvs()
        setCiExitCodePolicy()
        process.exitCode = previousExitCode
        server.close()
        await rm(directory, { recursive: true, force: true })
      }
    },
    60_000,
  )
})

it('returns early for disabled PR comments and reports a missing event payload', async () => {
  const previous = process.exitCode
  process.exitCode = 0
  const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
  try {
    await handleGithubComment(
      { SOCKET_CLI_DISABLE_SECURITY_COMMENT: 'true' },
      'strict',
    )
    expect(process.exitCode).toBe(0)
    expect(fail).not.toHaveBeenCalled()
    await handleGithubComment({}, 'strict')
    expect(process.exitCode).toBe(1)
    expect(fail).toHaveBeenCalledWith(
      expect.stringContaining('Check GITHUB_EVENT_PATH'),
    )
  } finally {
    fail.mockRestore()
    process.exitCode = previous
  }
})

it('ignores ordinary comments and reports missing credentials for a supported comment', async ({
  onTestFinished,
}) => {
  const directory = await mkdtemp(
    path.join(tmpdir(), 'socket-reply-credentials-'),
  )
  const file = path.join(directory, 'event.json')
  const previous = process.exitCode
  const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
  onTestFinished(async () => {
    testEnv.githubApiUrl = ''
    testEnv.githubToken = 'synthetic'
    setCiExitCodePolicy()
    process.exitCode = previous
    fail.mockRestore()
    await rm(directory, { recursive: true, force: true })
  })
  testEnv.githubApiUrl = 'http://127.0.0.1:1'
  testEnv.githubToken = ''
  process.exitCode = 0
  setCiExitCodePolicy({ disableBlocking: false })
  const env = { GITHUB_EVENT_PATH: file, GITHUB_REPOSITORY: repository }

  await writeFile(
    file,
    JSON.stringify({ ...event, comment: { ...reply, body: 'Thanks!' } }),
  )
  await handleGithubComment(env, 'strict')
  expect(process.exitCode).toBe(0)
  expect(fail).not.toHaveBeenCalled()

  await writeFile(file, JSON.stringify(event))
  await handleGithubComment(env, 'strict')
  expect(process.exitCode).toBe(2)
  expect(fail).toHaveBeenCalledWith(
    expect.stringContaining('SOCKET_CLI_GITHUB_TOKEN'),
  )
})

it('finds a comment from the authenticated updater and retains legacy findings', async () => {
  const previous = process.exitCode
  process.exitCode = 0
  const directory = await mkdtemp(path.join(tmpdir(), 'socket-reply-updater-'))
  const eventPath = path.join(directory, 'event.json')
  const findings = {
    id: 9,
    body:
      marker +
      '\n<!-- start-socket-alert-package:npm/@scope/pkg@1 -->\n' +
      table(row),
    user: { id: 23, login: 'scan-writer' },
  }
  const requests: string[] = []
  const server = createServer((request, response) => {
    const route = request.url?.split('?')[0] ?? ''
    requests.push(`${request.method} ${route}`)
    response.setHeader('Content-Type', 'application/json')
    if (route === '/repos/example/project/issues/42/comments') {
      response.end(JSON.stringify([findings, reply]))
    } else if (
      route === '/repos/example/project/collaborators/reviewer/permission'
    ) {
      response.end('{"permission":"write"}')
    } else if (route === '/user') {
      response.end('{"id":23}')
    } else {
      response.writeHead(404).end('{}')
    }
  })
  vi.resetModules()
  const { logger: freshLogger } = await import(
    '../../../../../src/utils/logger.mts'
  )
  const warn = vi.spyOn(freshLogger, 'warn').mockReturnValue(freshLogger)
  const { handleGithubComment: handleComment } = await import(
    '../../../../../src/commands/ci/handle-github-comment.mts'
  )
  try {
    await writeFile(eventPath, JSON.stringify(event))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address')
    }
    testEnv.githubApiUrl = `http://127.0.0.1:${address.port}`
    await handleComment(
      { GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: repository },
      'strict',
    )
    expect(requests).toContain('GET /user')
    expect(requests).toHaveLength(3)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('This old comment'),
    )
    expect(process.exitCode).toBe(0)
  } finally {
    warn.mockRestore()
    testEnv.githubApiUrl = ''
    process.exitCode = previous
    server.close()
    await rm(directory, { recursive: true, force: true })
  }
})
