import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

interface DownloadStep {
  env?: Record<string, string>
  name?: string
  run?: string
}
const workflow = parse(
  readFileSync(
    new URL('../../../.github/workflows/publish-npm.yml', import.meta.url),
    'utf8',
  ),
) as {
  jobs: {
    verify: { steps: DownloadStep[] }
    publish: { steps: DownloadStep[] }
    rehearse: { steps: DownloadStep[] }
    notarize: { steps: DownloadStep[] }
  }
}
const download = workflow.jobs.verify.steps.find(
  step => step.name === 'Verify artifact transfer',
)!.run!
const directories: string[] = []
const filenames = [
  'socket-1.2.3.tgz',
  'socketsecurity-cli-1.2.3.tgz',
  'socketsecurity-cli-with-sentry-1.2.3.tgz',
]

function downloadFixture(names = filenames, artifact = 'npm-release-tarballs') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'release-download-'))
  directories.push(root)
  const source = path.join(root, 'source')
  const bin = path.join(root, 'bin')
  const destination = path.join(root, 'dist')
  mkdirSync(source)
  mkdirSync(bin)
  for (const name of names) {
    writeFileSync(path.join(source, name), 'verified package bytes')
  }
  const archive = path.join(root, 'fixture.zip')
  if (process.platform === 'win32') {
    execFileSync(
      path.join(process.env['SystemRoot']!, 'System32', 'tar.exe'),
      ['-a', '-cf', archive, ...names],
      { cwd: source },
    )
  } else {
    execFileSync('zip', ['-q', archive, ...names], { cwd: source })
  }
  const metadata = path.join(root, 'fixture.json')
  writeFileSync(
    metadata,
    JSON.stringify({
      workflow_run: { id: 123 },
      name: artifact + '-1',
      expired: false,
    }),
  )
  writeFileSync(
    path.join(bin, 'fake-gh.cjs'),
    `const fs = require('node:fs')
const endpoint = process.argv[3]
if (endpoint.includes('/contents/')) {
  const url = new URL(endpoint, 'https://api.github.com/')
  if (url.searchParams.get('ref') !== process.env.GITHUB_WORKFLOW_SHA) {
    throw new Error('Expected scripts from the workflow revision')
  }
  const filename = url.pathname.split('/contents/')[1]
  process.stdout.write(fs.readFileSync(require('node:path').join(process.env.FIXTURE_REPO, filename)))
} else {
  const id = endpoint.match(/artifacts\\/(\\d+)/)[1]
  const fixture = JSON.parse(process.env.ARTIFACT_FIXTURES)[id]
  process.stdout.write(fs.readFileSync(endpoint.endsWith('/zip') ? fixture.archive : fixture.metadata))
}
`,
  )
  writeFileSync(
    path.join(bin, 'gh'),
    '#!/bin/sh\nexec node "$(dirname "$0")/fake-gh.cjs" "$@"\n',
    { mode: 0o700 },
  )
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}`,
    ROOT_RECEIPT:
      '456:' + createHash('sha256').update(readFileSync(archive)).digest('hex'),
    DIST_DIRECTORY: destination,
    ARTIFACT_FIXTURES: JSON.stringify({ 456: { archive, metadata } }),
    GITHUB_REPOSITORY: 'fixture/release-cli',
    GITHUB_RUN_ID: '123',
    RUNNER_TEMP: root,
    VERSION: '1.2.3',
    FIXTURE_REPO: path.resolve(import.meta.dirname, '../../..'),
    GITHUB_WORKFLOW_SHA: 'a'.repeat(40),
  }
  return { destination, env, metadata, archive }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function runDownloadSteps(
  steps: DownloadStep[],
  downloadName: string,
  env: NodeJS.ProcessEnv,
) {
  const loader = steps.find(step => step.env?.['WORKFLOW_FILES'])
  const downloadStep = steps.find(step => step.name === downloadName)
  if (!loader?.run || !downloadStep?.run) {
    throw new Error(`Missing workflow steps for ${downloadName}`)
  }
  return spawnSync(
    'bash',
    ['-e', '-c', [loader.run, downloadStep.run].join('\n')],
    {
      cwd: env['RUNNER_TEMP'],
      env: { ...env, WORKFLOW_FILES: loader.env?.['WORKFLOW_FILES'] },
      encoding: 'utf8',
    },
  )
}

describe('verified release artifact download', () => {
  it('downloads only the original Mac upload for a notarization retry', () => {
    const version = '2.1.0-rc.0'
    const filename = `socketsecurity-socket-cli-darwin-arm64-${version}.tgz`
    const fixture = downloadFixture([filename], 'native-darwin-arm64')
    const result = runDownloadSteps(
      workflow.jobs.notarize.steps,
      'Download the signed Mac package by receipt',
      {
        ...fixture.env,
        ARTIFACT_RUN: fixture.env.GITHUB_RUN_ID,
        GITHUB_RUN_ID: '999',
        ROOT_ARTIFACT: 'native-darwin-arm64',
        VERSION: version,
      },
    )
    expect(result.status, result.stderr).toBe(0)
    expect(readdirSync(fixture.destination)).toEqual([filename])
  })

  it('collects the release patch by receipt for the App job', () => {
    const fixture = downloadFixture(['release.patch'], 'release-bump')
    const result = spawnSync('bash', ['-c', download], {
      env: { ...fixture.env, ROOT_ARTIFACT: 'release-bump' },
      encoding: 'utf8',
    })
    expect(result.status, result.stderr).toBe(0)
    expect(
      readFileSync(path.join(fixture.destination, 'release.patch'), 'utf8'),
    ).toBe('verified package bytes')
  })

  it(
    'requires all platform receipts before collecting an RC',
    { timeout: 30_000 },
    () => {
      const fixture = downloadFixture(['socket-2.1.0-rc.0.tgz'])
      const result = spawnSync('bash', ['-c', download], {
        env: { ...fixture.env, VERSION: '2.1.0-rc.0', NATIVE_RECEIPTS: '{}' },
        encoding: 'utf8',
      })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('Platform upload receipts')
    },
  )

  it.each(['2.1.1-rc.2', '2.1.1-rc.3'])(
    'collects the launcher and every platform package shipped for %s',
    { timeout: 30_000 },
    version => {
      const launcher = `socket-${version}.tgz`
      const fixture = downloadFixture([launcher], 'npm-native-launcher')
      const artifacts = JSON.parse(fixture.env.ARTIFACT_FIXTURES)
      const receipts: Record<string, string> = {}
      const expected = [launcher]
      for (const [i, target] of [
        'darwin-arm64',
        'linux-arm64',
        'linux-x64',
        ...(version === '2.1.1-rc.2' ? [] : ['linux-x64-musl']),
        'win32-arm64',
        'win32-x64',
      ].entries()) {
        const filename = `socketsecurity-socket-cli-${target}-${version}.tgz`
        const platform = downloadFixture([filename])
        const id = String(500 + i)
        writeFileSync(
          platform.metadata,
          JSON.stringify({
            workflow_run: { id: 123 },
            name: `native-${target}-2`,
            expired: false,
          }),
        )
        artifacts[id] = {
          archive: platform.archive,
          metadata: platform.metadata,
        }
        receipts[target] = platform.env.ROOT_RECEIPT.replace(/^456:/u, `${id}:`)
        expected.push(filename)
      }
      const result = spawnSync('bash', ['-c', download], {
        env: {
          ...fixture.env,
          VERSION: version,
          ROOT_ARTIFACT: 'npm-native-launcher',
          ARTIFACT_FIXTURES: JSON.stringify(artifacts),
          NATIVE_RECEIPTS: JSON.stringify(receipts),
        },
        encoding: 'utf8',
      })
      expect(result.status, result.stderr).toBe(0)
      expect(readdirSync(fixture.destination).sort()).toEqual(expected.sort())
    },
  )

  it.each(['rehearse', 'publish'] as const)(
    'collects the stable tarballs without a checkout in %s',
    job => {
      const fixture = downloadFixture()
      const result = runDownloadSteps(
        workflow.jobs[job].steps,
        'Download verified tarballs',
        {
          ...fixture.env,
          ARTIFACT_RUN: fixture.env.GITHUB_RUN_ID,
          NATIVE_VERSION: '',
        },
      )
      expect(result.status, result.stderr).toBe(0)
      const stable = path.join(fixture.destination, 'stable')
      expect(readdirSync(stable).sort()).toEqual([...filenames].sort())
      expect(readFileSync(path.join(stable, filenames[0]!), 'utf8')).toBe(
        'verified package bytes',
      )
    },
  )

  it('refuses altered archive bytes', () => {
    const fixture = downloadFixture()
    fixture.env.ROOT_RECEIPT = '456:' + '0'.repeat(64)
    expect(
      spawnSync('bash', ['-c', download], { env: fixture.env }).status,
    ).not.toBe(0)
  })

  it('refuses artifacts from another workflow run', () => {
    const fixture = downloadFixture()
    fixture.env.GITHUB_RUN_ID = '999'
    expect(
      spawnSync('bash', ['-c', download], { env: fixture.env }).status,
    ).not.toBe(0)
  })

  it('refuses unexpected archive entries', () => {
    const fixture = downloadFixture([...filenames, 'unexpected.txt'])
    expect(
      spawnSync('bash', ['-c', download], { env: fixture.env }).status,
    ).not.toBe(0)
  })
})
