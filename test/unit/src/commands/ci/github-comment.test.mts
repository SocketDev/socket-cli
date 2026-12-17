import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { json } from 'node:stream/consumers'

import { describe, expect, it } from 'vitest'

import { getScanCommentMarkers } from '../../../../../src/commands/ci/comment-markers.mts'
import { filterGithubFindings } from '../../../../../src/commands/ci/filter-github-findings.mts'
import { githubIgnoreEvent } from '../../../../../src/commands/ci/handle-github-comment.mts'
import constants from '../../../../../src/constants.mts'
import { spawnSocketCli } from '../../../../utils.mts'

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

  it('only edits the bot comment for a live, authorized reply and then reacts', async () => {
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
        writes.push([request.method, route, await json(request)])
        response.end('{}')
      } else if (route === '/repos/example/project/issues/42/comments') {
        response.end(JSON.stringify([spoof, findings, current]))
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
      const run = async (...flags: string[]) => {
        const result = await spawnSocketCli(
          constants.binCliPath,
          ['ci', ...flags],
          {
            cwd: directory,
            env: {
              GITHUB_API_URL: `http://127.0.0.1:${address.port}`,
              GITHUB_REPOSITORY: repository,
              GITHUB_EVENT_NAME: 'issue_comment',
              GITHUB_EVENT_PATH: eventPath,
              SOCKET_CLI_GITHUB_TOKEN: 'synthetic',
            },
          },
        )
        expect(result.code, result.stderr).toBe(revision === '"first"' ? 0 : 3)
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
      server.close()
      await rm(directory, { recursive: true, force: true })
    }
  }, 60000)
})
