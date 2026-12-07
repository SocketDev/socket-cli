import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import {
  checkWorkflowActions,
  disallowedActionReferences,
} from '../../../../scripts/ci/check-actions.mts'

const directories: string[] = []

function actionFixture(reference: string) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'workflow-actions-test-'))
  directories.push(root)
  const github = path.join(root, '.github')
  const workflows = path.join(github, 'workflows')
  const actions = path.join(github, 'actions')
  mkdirSync(workflows, { recursive: true })
  mkdirSync(actions, { recursive: true })
  const workflow = path.join(workflows, 'build.yml')
  writeFileSync(
    workflow,
    `jobs:\n  build:\n    steps:\n      - uses: ${JSON.stringify(reference)}\n`,
  )
  return { actions, github, root, workflow }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { force: true, recursive: true })
  }
})

describe('workflow action policy', () => {
  it('rejects external actions and reusable workflows', () => {
    expect(
      disallowedActionReferences(
        parse(`
jobs:
  reused:
    uses: example/build/.github/workflows/build.yml@v1
  build:
    steps:
      - uses: actions/checkout@v6
      - uses: docker://alpine:latest
`),
      ),
    ).toEqual([
      'example/build/.github/workflows/build.yml@v1',
      'actions/checkout@v6',
      'docker://alpine:latest',
    ])
  })

  it('accepts local actions and shell steps', () => {
    expect(
      disallowedActionReferences(
        parse(`
runs:
  using: composite
  steps:
    - uses: ./.github/actions/upload-artifact
    - run: echo ready
`),
      ),
    ).toEqual([])
  })

  it.each([
    './scripts/actions/tool',
    './.github/workflows/tool',
    './.github/actions',
    './.github/actions/tool/',
    './.github/actions/../external',
    './.github/actions/./tool',
    './.github/actions/tool/../../external',
    './.github/actions//tool',
    './.github/actions/tool\\external',
    './.github/actions/%2e%2e/external',
    './.github/actions/tool@revision',
  ])(
    'rejects a local action outside the permitted path syntax: %s',
    reference => {
      const fixture = actionFixture(reference)
      expect(checkWorkflowActions(fixture.github)).toEqual([
        `${fixture.workflow}: ${reference}`,
      ])
    },
  )

  it('accepts nested repository action directories and inspects their definitions', () => {
    const fixture = actionFixture('./.github/actions/build/tool')
    const directory = path.join(fixture.actions, 'build', 'tool')
    mkdirSync(directory, { recursive: true })
    const action = path.join(directory, 'action.yml')
    writeFileSync(
      action,
      'runs:\n  using: composite\n  steps:\n    - run: echo ready\n',
    )
    expect(checkWorkflowActions(fixture.github)).toEqual([])
    writeFileSync(
      action,
      'runs:\n  using: composite\n  steps:\n    - uses: actions/checkout@v6\n',
    )
    expect(checkWorkflowActions(fixture.github)).toEqual([
      `${action}: actions/checkout@v6`,
    ])
  })

  it('rejects a linked action directory without following it', () => {
    const fixture = actionFixture('./.github/actions/linked')
    const outside = path.join(fixture.root, 'external-action')
    mkdirSync(outside)
    writeFileSync(
      path.join(outside, 'action.yml'),
      'runs:\n  using: composite\n  steps:\n    - uses: actions/checkout@v6\n',
    )
    const linked = path.join(fixture.actions, 'linked')
    symlinkSync(outside, linked, 'dir')
    const findings = checkWorkflowActions(fixture.github)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain(linked)
  })

  it('rejects linked action files and broken links', () => {
    const fixture = actionFixture('./.github/actions/linked')
    const directory = path.join(fixture.actions, 'linked')
    mkdirSync(directory)
    const linked = path.join(directory, 'action.yml')
    symlinkSync(path.join(fixture.root, 'absent-action.yml'), linked)
    const findings = checkWorkflowActions(fixture.github)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain(linked)
  })

  it('rejects a linked scan root', () => {
    const fixture = actionFixture('./.github/actions/tool')
    const linked = path.join(fixture.root, 'linked-github')
    symlinkSync(fixture.github, linked, 'dir')
    const findings = checkWorkflowActions(linked)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain(linked)
  })

  it('enforces the policy for every repository workflow and local action', () => {
    expect(checkWorkflowActions('.github')).toEqual([])
  })

  it("resolves every relative import of a local action's entry", () => {
    const actions = path.join('.github', 'actions')
    const unresolved = readdirSync(actions).flatMap(action =>
      readdirSync(path.join(actions, action))
        .filter(file => /^index\.m?[jt]s$/.test(file))
        .flatMap(file => {
          const entry = path.join(actions, action, file)
          return [...readFileSync(entry, 'utf8').matchAll(/from '(\.[^']+)'/g)]
            .map(match => match[1]!)
            .filter(
              specifier =>
                !existsSync(path.resolve(path.dirname(entry), specifier)),
            )
            .map(specifier => `${entry}: ${specifier}`)
        }),
    )
    expect(unresolved).toEqual([])
  })
})

describe('CI scheduling', () => {
  const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
  const e2e = parse(readFileSync('.github/workflows/e2e-tests.yml', 'utf8'))

  it('uses registered pnpm scripts and keeps their names sorted', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>
    }
    const scriptNames = Object.keys(scripts)
    expect(scriptNames).toEqual([...scriptNames].sort())

    const workflowCommands = [ci, e2e].flatMap(workflow =>
      Object.values<{ steps: Array<{ run?: string }> }>(workflow.jobs).flatMap(
        job => job.steps.map(step => step.run ?? ''),
      ),
    )
    for (const command of [...workflowCommands, ...Object.values(scripts)]) {
      for (const [, scriptName] of command.matchAll(/\bpnpm run ([\w:-]+)/gu)) {
        expect(Object.hasOwn(scripts, scriptName!), command).toBe(true)
      }
    }
  })

  it('cancels superseded PR runs without cancelling protected pushes', () => {
    expect(ci.concurrency['cancel-in-progress']).toBe(
      "${{ github.event_name == 'pull_request' }}",
    )
    expect(ci.concurrency.group).toContain('github.event.pull_request.number')
    expect(ci.concurrency.group).toContain('github.run_id')
  })

  it('runs E2E and regular tests in one fail-fast PR matrix', () => {
    const { matrix } = ci.jobs.test.strategy
    expect(matrix.suite).toContain(`'["regular", "e2e"]'`)
    expect(matrix.suite).toContain("github.event_name == 'pull_request'")
    expect(matrix.exclude).toEqual([
      { suite: 'e2e', lane: 'windows-bash' },
      { suite: 'e2e', lane: 'windows-pwsh' },
    ])
    expect(ci.jobs.test.steps).toContainEqual(
      expect.objectContaining({
        if: "matrix.suite == 'e2e'",
        run: 'pnpm run test:e2e --bail=1',
      }),
    )
    expect(ci.jobs.test.steps).toContainEqual(
      expect.objectContaining({
        if: "matrix.suite == 'regular' && matrix.shell == 'bash'",
        run: 'pnpm run test:ci',
      }),
    )
    expect(e2e.on).toEqual({ workflow_dispatch: null })
  })

  it('enables fail-fast on every CI and E2E matrix', () => {
    for (const workflow of [ci, e2e]) {
      const jobs = Object.values<{
        strategy?: { matrix?: unknown; 'fail-fast'?: boolean }
      }>(workflow.jobs)
      for (const { strategy } of jobs) {
        if (strategy?.matrix) {
          expect(strategy['fail-fast']).toBe(true)
        }
      }
    }
  })

  it('cancels active jobs after the first CI failure', () => {
    expect(ci.permissions.actions).toBeUndefined()
    expect(ci.jobs.typecheck.needs).toBeUndefined()
    expect(ci.jobs.test.needs).toEqual(['lint', 'typecheck'])
    expect(ci.jobs['bazel-windows'].needs).toBe('test')
    for (const name of ['native-cli-pr', 'native-cli-writer']) {
      expect(ci.jobs[name].needs).toBe('test')
    }
    for (const name of [
      'lint',
      'typecheck',
      'test',
      'bazel-windows',
      'native-cli-pr',
      'native-cli-writer',
    ]) {
      expect(ci.jobs[name].permissions).toEqual({
        actions: 'write',
        contents: 'read',
      })
      expect(ci.jobs[name].steps).toContainEqual(
        expect.objectContaining({
          name: 'Cancel remaining CI jobs after failure',
          if: "${{ failure() && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) }}",
          run: 'gh run cancel "$GITHUB_RUN_ID" --repo "$GITHUB_REPOSITORY"',
        }),
      )
    }
  })
})
