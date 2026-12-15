import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import {
  readReleaseCommits,
  readReleaseHistory,
} from '../../../scripts/release/history.mts'
import {
  deriveNextVersion,
  parseConventionalCommits,
} from '../../../scripts/release/version.mts'

// On Windows, setting up a real Git repo can take longer than five seconds.
const gitSuite = { timeout: 15_000 }
const directories: string[] = []

function createReleaseRepository() {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'release-history-'))
  directories.push(cwd)
  function git(args: readonly string[]): string {
    return execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=River Morgan',
        '-c',
        'user.email=river@example.com',
        ...args,
      ],
      { cwd, encoding: 'utf8', input: '', timeout: 10_000 },
    ).trim()
  }
  git(['init', '--initial-branch=fixture-release'])
  const tree = git(['mktree'])
  function commit(subject: string, parent?: string): string {
    return git([
      'commit-tree',
      tree,
      ...(parent ? ['-p', parent] : []),
      '-m',
      subject,
    ])
  }
  // A commit whose tree holds a package.json at `version`.
  function commitManifest(
    subject: string,
    version: string,
    parent?: string,
    seaRcVersion?: string,
    legacyManifest = false,
  ): string {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd,
      encoding: 'utf8',
      input:
        JSON.stringify(
          {
            name: 'fixture',
            version,
            ...(seaRcVersion &&
              (legacyManifest
                ? { socketCliPrereleaseVersion: seaRcVersion }
                : { socket: { publish: { sea: { version: seaRcVersion } } } })),
          },
          null,
          2,
        ) + '\n',
    }).trim()
    const manifestTree = execFileSync('git', ['mktree'], {
      cwd,
      encoding: 'utf8',
      input: `100644 blob ${blob}\tpackage.json\n`,
    }).trim()
    return git([
      'commit-tree',
      manifestTree,
      ...(parent ? ['-p', parent] : []),
      '-m',
      subject,
    ])
  }
  return { commit, commitManifest, cwd, git }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { force: true, recursive: true, maxRetries: 5 })
  }
})

describe('release history and version reservations', gitSuite, () => {
  it('reserves unlanded bump tags without including them in landed history', async () => {
    const repository = createReleaseRepository()
    const base = repository.commit('chore(release): 1.1.10')
    const head = repository.commit('fix(cli): retry interrupted scan', base)
    repository.git(['update-ref', 'refs/heads/fixture-release', head])
    repository.git(['tag', 'v1.1.10', base])
    for (const version of ['1.1.11', '1.1.12', '2.0.0']) {
      const bump = repository.commit(`chore(release): ${version}`, head)
      repository.git(['tag', `v${version}`, bump])
    }
    repository.git(['tag', 'v2.9.0', base])
    const history = await readReleaseHistory(
      repository.cwd,
      '1.1.11-prerelease',
      undefined,
      '1.1.10',
    )
    expect(history).toEqual({
      anchorRef: 'v1.1.10',
      reservedVersions: ['v1.1.10', 'v1.1.11', 'v1.1.12'],
      tagVersions: ['v1.1.10'],
    })
    const commits = parseConventionalCommits(
      await readReleaseCommits(repository.cwd, history.anchorRef),
    )
    expect(commits.map(commit => commit.hash)).toEqual([head])
    expect(
      deriveNextVersion({
        commits,
        manifestVersion: '1.1.11-prerelease',
        publishedVersion: '1.1.10',
        reservedVersions: history.reservedVersions,
        tagVersions: history.tagVersions,
      }),
    ).toMatchObject({ base: '1.1.10', level: 'patch', version: '1.1.13' })
  })

  it('keeps the feature bump anchored to landed history after a burned minor', async () => {
    const repository = createReleaseRepository()
    const base = repository.commit('chore(release): 1.1.10')
    const head = repository.commit('feat(cli): add report export', base)
    repository.git(['update-ref', 'refs/heads/fixture-release', head])
    repository.git(['tag', 'v1.1.10', base])
    for (const version of ['1.2.0', '1.2.1']) {
      repository.git([
        'tag',
        `v${version}`,
        repository.commit(`chore(release): ${version}`, head),
      ])
    }
    const history = await readReleaseHistory(
      repository.cwd,
      '1.1.11-prerelease',
      undefined,
      '1.1.10',
    )
    const commits = parseConventionalCommits(
      await readReleaseCommits(repository.cwd, history.anchorRef),
    )
    expect(
      deriveNextVersion({
        commits,
        manifestVersion: '1.1.11-prerelease',
        reservedVersions: history.reservedVersions,
        tagVersions: history.tagVersions,
      }),
    ).toMatchObject({ base: '1.1.10', level: 'minor', version: '1.2.2' })
  })

  it('anchors to the squash commit that landed a release tagged off the line', async () => {
    const repository = createReleaseRepository()
    const base = repository.commitManifest('chore(release): 1.4.1', '1.4.1')
    repository.git(['tag', 'v1.4.1', base])
    const fix = repository.commitManifest(
      'fix(cli): handle timeouts',
      '1.4.1',
      base,
    )
    const bump = repository.commitManifest(
      'chore(release): 1.4.2',
      '1.4.2',
      fix,
    )
    repository.git(['tag', 'v1.4.2', bump])
    const squash = repository.commitManifest(
      'chore(release): 1.4.2 (#12)',
      '1.4.2',
      fix,
    )
    const head = repository.commitManifest(
      'fix(cli): quote paths',
      '1.4.2',
      squash,
    )
    repository.git(['update-ref', 'refs/heads/fixture-release', head])
    const history = await readReleaseHistory(
      repository.cwd,
      '1.4.2',
      undefined,
      '1.4.2',
    )
    expect(history).toEqual({
      anchorRef: squash,
      reservedVersions: ['v1.4.1', 'v1.4.2'],
      tagVersions: ['v1.4.1', 'v1.4.2'],
    })
    const commits = parseConventionalCommits(
      await readReleaseCommits(repository.cwd, history.anchorRef),
    )
    expect(commits.map(commit => commit.hash)).toEqual([head])
    expect(
      deriveNextVersion({
        commits,
        manifestVersion: '1.4.2',
        publishedVersion: '1.4.2',
        reservedVersions: history.reservedVersions,
        tagVersions: history.tagVersions,
      }),
    ).toMatchObject({ base: '1.4.2', level: 'patch', version: '1.4.3' })
  })

  it('retains stable changes when a later RC bump carries the squash-landed stable version', async () => {
    const { commitManifest, cwd, git } = createReleaseRepository()
    const base = commitManifest('initial v1.x', '1.18.0')
    const tagged = commitManifest('prepare stable release', '1.18.1', base)
    const landed = commitManifest(
      'prepare stable release (#123)',
      '1.18.1',
      base,
    )
    const feature = commitManifest(
      'feat(cli): add report export',
      '1.18.1',
      landed,
    )
    const rc = commitManifest(
      'chore(release): 2.1.0-rc.0',
      '1.18.1',
      feature,
      '2.1.0-rc.0',
    )
    git(['tag', 'v1.18.1', tagged])
    git(['update-ref', 'refs/heads/fixture-release', rc])

    const history = await readReleaseHistory(cwd, '1.18.1', 1, '1.18.1')
    expect(history.anchorRef).toBe(landed)
    const commits = parseConventionalCommits(
      await readReleaseCommits(cwd, history.anchorRef),
    )
    expect(commits.map(commit => commit.hash)).toContain(feature)
    expect(
      deriveNextVersion({
        commits,
        manifestVersion: '1.18.1',
        publishedVersion: '1.18.1',
        reservedVersions: history.reservedVersions,
        tagVersions: history.tagVersions,
      }),
    ).toMatchObject({ level: 'minor', version: '1.19.0' })
  })

  it('keeps the release anchor when a commit moves the SEA RC field', async () => {
    const { commitManifest, cwd, git } = createReleaseRepository()
    const rc = '2.1.0-rc.0'
    const base = commitManifest('initial commit', '1.18.0')
    const tagged = commitManifest('prepare RC', '1.18.0', base, rc, true)
    const landed = commitManifest('prepare RC (#123)', '1.18.0', base, rc, true)
    const migrated = commitManifest(
      'move the SEA RC field',
      '1.18.0',
      landed,
      rc,
    )
    git(['tag', `v${rc}`, tagged])
    git(['update-ref', 'refs/heads/fixture-release', migrated])
    const history = await readReleaseHistory(cwd, rc, 2, rc)
    expect(history.anchorRef).toBe(landed)
  })

  it('uses the complete history for an untagged release line', async () => {
    const repository = createReleaseRepository()
    const head = repository.commit('feat(cli): add initial command')
    repository.git(['update-ref', 'refs/heads/fixture-release', head])
    repository.git(['tag', 'v2.0.0', head])
    const history = await readReleaseHistory(repository.cwd, '1.0.0-prerelease')
    expect(history).toEqual({
      anchorRef: undefined,
      reservedVersions: [],
      tagVersions: [],
    })
    expect(
      parseConventionalCommits(
        await readReleaseCommits(repository.cwd, history.anchorRef),
      ).map(commit => commit.hash),
    ).toEqual([head])
  })

  it('carries burned tagged attempts forward from the last published tag', async () => {
    const repository = createReleaseRepository()
    const publicRelease = repository.commitManifest(
      'chore(release): 2.1.0-rc.0',
      '2.1.0-rc.0',
    )
    const firstChange = repository.commitManifest(
      'fix(cli): add first change',
      '2.1.0-rc.0',
      publicRelease,
    )
    const burned = repository.commitManifest(
      'chore(release): 2.1.0-rc.1',
      '2.1.0-rc.1',
      firstChange,
    )
    const secondChange = repository.commitManifest(
      'fix(cli): add second change',
      '2.1.0-rc.1',
      burned,
    )
    repository.git(['update-ref', 'refs/heads/fixture-release', secondChange])
    repository.git(['tag', 'v2.1.0-rc.0', publicRelease])
    repository.git(['tag', 'v2.1.0-rc.1', burned])

    const history = await readReleaseHistory(
      repository.cwd,
      '2.1.0-rc.1',
      2,
      '2.1.0-rc.0',
    )
    expect(history.anchorRef).toBe('v2.1.0-rc.0')
    const commits = parseConventionalCommits(
      await readReleaseCommits(repository.cwd, history.anchorRef),
    )
    expect(commits.map(commit => commit.description)).toContain(
      'add first change',
    )
    expect(commits.map(commit => commit.description)).toContain(
      'add second change',
    )
  })

  it('fails closed if a published version has no tag', async () => {
    const repository = createReleaseRepository()
    const head = repository.commitManifest('fix(cli): a change', '1.2.3')
    repository.git(['update-ref', 'refs/heads/fixture-release', head])
    await expect(
      readReleaseHistory(repository.cwd, '1.2.3', 1, '1.2.2'),
    ).rejects.toThrow('Published release 1.2.2 has no matching git tag')
  })
})

const publishWorkflow = parse(
  readFileSync(
    new URL('../../../.github/workflows/publish-npm.yml', import.meta.url),
    'utf8',
  ),
) as { jobs: { verify: { steps: Array<{ name?: string; run?: string }> } } }
const checkoutRelease = publishWorkflow.jobs.verify.steps.find(
  step => step.name === 'Check out the release commit',
)!.run!

function selectLane(cwd: string, lane: string) {
  const output = path.join(cwd, 'release-output')
  execFileSync(
    'git',
    ['checkout', '-q', '--detach', 'refs/heads/fixture-release'],
    {
      cwd,
    },
  )
  execFileSync('bash', ['-c', checkoutRelease], {
    cwd,
    env: {
      ...process.env,
      DRY_RUN: 'false',
      GITHUB_OUTPUT: output,
      GITHUB_REF: 'refs/heads/v1.x',
      RELEASE_LANE: lane,
      REQUESTED_VERSION: '',
    },
    stdio: 'pipe',
  })
  return readFileSync(output, 'utf8').trimEnd().split(/\r?\n/u)
}

describe('selecting a publish lane from merged history', gitSuite, () => {
  it.each([
    {
      lane: 'paired',
      expectedVersion: '1.18.1',
      expectedNative: '2.1.0-rc.0',
      expectedCommit: 'paired',
    },
    {
      lane: 'v1.x',
      expectedVersion: '1.18.2',
      expectedNative: '',
      expectedCommit: 'stable',
    },
    {
      lane: 'v2-rc',
      expectedVersion: '',
      expectedNative: '2.1.0-rc.1',
      expectedCommit: 'head',
    },
  ])(
    'selects the newest preparation for $lane',
    ({ expectedCommit, expectedNative, expectedVersion, lane }) => {
      const { commitManifest, cwd, git } = createReleaseRepository()
      const base = commitManifest('initial v1.x', '1.18.0')
      const paired = commitManifest(
        'prepare paired release',
        '1.18.1',
        base,
        '2.1.0-rc.0',
      )
      const stable = commitManifest(
        'prepare v1.x only',
        '1.18.2',
        paired,
        '2.1.0-rc.0',
      )
      const native = commitManifest(
        'prepare v2-rc only',
        '1.18.2',
        stable,
        '2.1.0-rc.1',
      )
      const head = commitManifest(
        'follow-up change',
        '1.18.2',
        native,
        '2.1.0-rc.1',
      )
      const commits = { head, native, paired, stable } as const
      git(['update-ref', 'refs/heads/fixture-release', head])

      expect(selectLane(cwd, lane)).toEqual(
        lane === 'v2-rc'
          ? [`native-version=${expectedNative}`]
          : [`version=${expectedVersion}`, `native-version=${expectedNative}`],
      )
      expect(git(['rev-parse', 'HEAD'])).toBe(
        commits[expectedCommit as keyof typeof commits],
      )
    },
    // Each lane builds a five-commit Git history and runs the publish checkout in Bash.
    30_000,
  )

  it('allows an independent publish from a paired preparation', () => {
    const { commitManifest, cwd, git } = createReleaseRepository()
    const base = commitManifest('initial v1.x', '1.18.0')
    const paired = commitManifest(
      'prepare both versions',
      '1.18.1',
      base,
      '2.1.0-rc.0',
    )
    git(['update-ref', 'refs/heads/fixture-release', paired])

    expect(selectLane(cwd, 'v2-rc')).toEqual(['native-version=2.1.0-rc.0'])
    expect(git(['rev-parse', 'HEAD'])).toBe(paired)
  })

  it('uses the prepared RC from the current v1.x manifest', () => {
    const { commitManifest, cwd, git } = createReleaseRepository()
    const base = commitManifest('initial v1.x', '1.18.0')
    const legacy = commitManifest('prepare legacy RC', '2.1.0-rc.4', base)
    const stable = commitManifest(
      'prepare v1.x only',
      '1.18.1',
      legacy,
      '2.1.0-rc.4',
    )
    git(['update-ref', 'refs/heads/fixture-release', stable])

    expect(selectLane(cwd, 'v2-rc')).toEqual(['native-version=2.1.0-rc.4'])
    expect(git(['rev-parse', 'HEAD'])).toBe(stable)
  })

  it('rejects a paired publish when the two versions came from separate commits', () => {
    const { commitManifest, cwd, git } = createReleaseRepository()
    const base = commitManifest('initial v1.x', '1.18.0')
    const stable = commitManifest('prepare v1.x only', '1.18.1', base)
    const native = commitManifest(
      'prepare v2-rc only',
      '1.18.1',
      stable,
      '2.1.0-rc.0',
    )
    git(['update-ref', 'refs/heads/fixture-release', native])

    expect(() => selectLane(cwd, 'paired')).toThrow(
      'No merged release preparation for paired',
    )
    expect(git(['rev-parse', 'HEAD'])).toBe(native)
  })

  it('anchors a superseded RC tag to the commit that introduced it', async () => {
    const { commitManifest, cwd, git } = createReleaseRepository()
    const base = commitManifest('initial v1.x', '1.18.0')
    const tagged = commitManifest(
      'prepare v2-rc only',
      '1.18.0',
      base,
      '2.1.0-rc.1',
    )
    const landed = commitManifest(
      'prepare v2-rc only (#123)',
      '1.18.0',
      base,
      '2.1.0-rc.1',
    )
    const newer = commitManifest(
      'prepare v1.x only',
      '1.18.1',
      landed,
      '2.1.0-rc.1',
    )
    git(['tag', 'v2.1.0-rc.1', tagged])
    git(['update-ref', 'refs/heads/fixture-release', newer])

    const history = await readReleaseHistory(cwd, '1.18.1', 2, '2.1.0-rc.1')
    expect(history.anchorRef).toBe(landed)
  })
})
