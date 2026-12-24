import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

type Job = {
  name: string
  permissions: Record<string, string>
  steps: Array<{
    env?: Record<string, string>
    run?: string
    uses?: string
    with?: Record<string, unknown>
  }>
}

function example(suffix: string) {
  const file = new URL(
    `../../../../docs/examples/workflows/github-actions${suffix}.yml`,
    import.meta.url,
  )
  return parse(readFileSync(file, 'utf8')) as {
    on: Record<string, unknown>
    permissions: Record<string, string>
    jobs: Record<string, Job>
  }
}

const pr = example('')
const push = example('-push')
const comments = example('-comments')
const monorepo = example('-monorepo')

describe('GitHub Actions examples', () => {
  it('pins the CLI before checkout and uses the same checkout commit', () => {
    const installs = new Set()
    const pins = new Set()
    for (const workflow of [pr, push, comments, monorepo]) {
      expect(workflow.permissions).toEqual({})
      for (const job of Object.values(workflow.jobs)) {
        expect(job.name).toBeTruthy()
        if (job === monorepo.jobs['gate']) {
          continue
        }
        const install = job.steps[0]!
        expect(install.env).toEqual({ CLI_LOCK: '${{ vars.SOCKET_CLI_LOCK }}' })
        expect(install.run).toContain('npm ci --ignore-scripts')
        expect(install.uses).toBeUndefined()
        installs.add(install.run)
        const actions = job.steps.filter(step => step.uses)
        if (workflow === comments) {
          expect(actions).toEqual([])
          continue
        }
        expect(actions).toHaveLength(1)
        const checkout = actions[0]!
        expect(checkout.uses).toMatch(/^actions\/checkout@[a-f0-9]{40}$/u)
        expect(checkout.with).toEqual({
          'fetch-depth': 0,
          'persist-credentials': false,
        })
        pins.add(checkout.uses)
      }
    }
    expect(installs.size).toBe(1)
    expect(pins.size).toBe(1)
  })

  it('keeps the required check off push and reply jobs', () => {
    expect(pr.on).toEqual({
      pull_request: {
        types: expect.arrayContaining([
          'opened',
          'edited',
          'synchronize',
          'reopened',
          'ready_for_review',
        ]),
      },
    })
    expect(pr.jobs['scan']?.name).toBe('socket-security')
    expect(pr.jobs['scan']).not.toHaveProperty('if')
    expect(push.on).toEqual({ push: { branches: ['main'] } })
    expect(push.jobs['baseline']?.permissions).toEqual({ contents: 'read' })
    expect(JSON.stringify(push)).toContain('--report-only-full-scan')
    for (const workflow of [push, comments]) {
      for (const [id, job] of Object.entries(workflow.jobs)) {
        expect([id, job.name]).not.toContain('socket-security')
      }
    }
  })

  it('only lets PR jobs write comments and keeps code and keys out of replies', () => {
    expect(pr.jobs['scan']?.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'write',
    })
    expect(comments.on).toEqual({ issue_comment: { types: ['created'] } })
    expect(comments.jobs['replies']).toMatchObject({
      permissions: { 'pull-requests': 'write' },
      if: "github.event.issue.pull_request && startsWith(github.event.comment.body, '@SocketSecurity ignore')",
    })
    expect(pr).toMatchObject({
      concurrency: {
        group: 'socket-findings-${{ github.event.pull_request.number }}',
        queue: 'max',
      },
    })
    expect(comments.jobs['replies']).toMatchObject({
      concurrency: {
        group: 'socket-findings-${{ github.event.issue.number }}',
        queue: 'max',
      },
    })
    expect(JSON.stringify(comments)).not.toMatch(/secrets\.|git checkout/u)
    for (const workflow of [pr, comments]) {
      expect(JSON.stringify(workflow)).toContain(
        '--ignore-authorization strict',
      )
    }
  })

  it.skipIf(process.platform === 'win32')(
    'only skips real app folders that Git confirms have no changes',
    () => {
      const cwd = mkdtempSync(path.join(tmpdir(), 'socket-apps-'))
      const script = monorepo.jobs['scan']!.steps.at(-1)!.run!
      const run = (app: string, diff: number, event = 'pull_request') =>
        spawnSync('bash', ['-ec', `git() { return ${diff}; }\n${script}`], {
          cwd,
          encoding: 'utf8',
          env: {
            APP: app,
            BASE_SHA: event === 'push' ? '' : 'base',
            GITHUB_EVENT_NAME: event,
            RUNNER_TEMP: cwd,
            SOCKET_CLI_DIR: path.join(cwd, 'cli'),
            SOCKET_CLI_API_TOKEN: 'test',
          },
        })

      try {
        mkdirSync(path.join(cwd, 'apps/web'), { recursive: true })
        symlinkSync('web', path.join(cwd, 'apps/link'))
        const bin = path.join(cwd, 'cli/node_modules/.bin')
        mkdirSync(bin, { recursive: true })
        writeFileSync(path.join(bin, 'socket'), '#!/bin/sh\necho "$*"\n', {
          mode: 0o755,
        })

        for (const app of ['typo', 'link', '..', '../apps/web', '']) {
          expect(run(app, 0).status, app).toBe(1)
        }
        expect(run('web', 128).status).toBe(1)
        expect(run('web', 0)).toMatchObject({
          status: 0,
          stdout: 'No change in apps/web.\n',
        })
        const args =
          'ci --workspace-name web --sub-path apps/web --disable-ignore'
        expect(run('web', 1)).toMatchObject({ status: 0, stdout: `${args}\n` })
        expect(run('web', 0, 'push')).toMatchObject({
          status: 0,
          stdout: `${args} --report-only-full-scan\n`,
        })
      } finally {
        rmSync(cwd, { recursive: true, force: true })
      }
    },
  )

  it('reports a failed app scan even when other apps pass', () => {
    expect(monorepo.on['push']).toEqual(push.on['push'])
    expect(monorepo.on['pull_request']).toEqual(pr.on['pull_request'])
    expect(monorepo.jobs['scan']).toMatchObject({
      permissions: { contents: 'read' },
      strategy: { 'fail-fast': false },
    })
    expect(monorepo.jobs['gate']).toMatchObject({
      name: 'socket-security',
      needs: 'scan',
      if: 'always()',
      permissions: {},
      steps: [
        {
          env: { RESULT: '${{ needs.scan.result }}' },
          run: 'test "$RESULT" = success',
        },
      ],
    })
  })
})
