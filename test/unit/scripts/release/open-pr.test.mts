import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  closeSupersededPullRequests,
  commitViaGithubApi,
  upsertPullRequest,
} from '../../../../scripts/release/github-api.mts'
import {
  assertBumpOnly,
  bumpFiles,
  git,
  main,
  readFlag,
} from '../../../../scripts/release/open-release-pr.mts'
import {
  closeSupersededReleasePullRequests,
  openReleaseBranch,
  releasePullRequestBody,
  requireReleaseLane,
} from '../../../../scripts/release/release-branch.mts'

const PR_CONFIG = {
  apiUrl: 'https://api.example.test',
  base: 'v1.x',
  body: 'fixture body',
  head: 'npm-publish-v1.5.1',
  repo: 'fixture/release-cli',
  title: 'chore(release): 1.5.1',
  token: 'placeholder',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('release lane', () => {
  it.each(['v1.x', 'paired'] as const)(
    'includes the stable changelog in %s',
    lane => {
      expect(bumpFiles(requireReleaseLane(lane))).toEqual([
        'CHANGELOG.md',
        'package.json',
      ])
    },
  )

  it('expects only the manifest in v2-rc', () => {
    expect(bumpFiles(requireReleaseLane('v2-rc'))).toEqual(['package.json'])
  })

  it.each([undefined, '', 'preview', 'v2-rc-extra'])(
    'rejects invalid lane %s',
    lane => {
      expect(() => requireReleaseLane(lane)).toThrow(/Unknown release lane/)
    },
  )

  it('rejects an invalid dispatch before opening a PR', async () => {
    vi.stubEnv('RELEASE_LANE', 'preview')
    await expect(main(['--version', '2.1.0-rc.0'])).rejects.toThrow(
      'Unknown release lane: preview.',
    )
  })

  it('reports a missing version flag', async () => {
    await expect(main([])).rejects.toThrow('--version is required')
  })

  it('reads a populated flag and ignores a following flag', () => {
    expect(readFlag(['--version', '2.1.0-rc.0'], 'version')).toBe('2.1.0-rc.0')
    expect(readFlag(['--version', '--other'], 'version')).toBeUndefined()
    expect(readFlag([], 'version')).toBeUndefined()
  })

  it('runs Git from the repository root', async () => {
    expect((await git(['rev-parse', '--show-prefix'])).trim()).toBe('')
  })
})

describe('assertBumpOnly', () => {
  it('requires the version screenshot for a native bump and rejects unrelated files', () => {
    const screenshot = 'test/snapshots/termless/cli.native.socket-version.svg'
    const files = [
      'package.json',
      screenshot,
      'test/snapshots/termless/cli-behavior.native.config-get.svg',
    ]
    expect(() => assertBumpOnly(files, 'v2-rc', true)).not.toThrow()
    expect(() => assertBumpOnly(['package.json'], 'v2-rc', true)).toThrow(
      /version screenshot/,
    )
    expect(() =>
      assertBumpOnly([...files, 'scripts/test/native.mts'], 'v2-rc', true),
    ).toThrow()
    expect(() => assertBumpOnly([...files, 'CHANGELOG.md'], 'v1.x')).toThrow()
  })

  it('accepts exactly the changelog and the manifest in any order', () => {
    expect(() =>
      assertBumpOnly(['package.json', 'CHANGELOG.md'], 'paired'),
    ).not.toThrow()
  })

  it.each([
    [[]],
    [['package.json']],
    [['CHANGELOG.md', 'package.json', 'scripts/release/prepare.mts']],
    [['CHANGELOG.md', 'pnpm-lock.yaml']],
  ])('refuses %j', files => {
    expect(() => assertBumpOnly(files, 'v1.x')).toThrow(/exactly CHANGELOG.md/)
  })

  it('permits only the manifest for a prerelease', () => {
    expect(() => assertBumpOnly(['package.json'], 'v2-rc')).not.toThrow()
    expect(() =>
      assertBumpOnly(['CHANGELOG.md', 'package.json'], 'v2-rc'),
    ).toThrow(/exactly package.json/)
  })
})

describe('release commit', () => {
  it('includes the rendered SVG and manifest bytes in the same Git tree', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ sha: 'tree' }, 201))
      .mockResolvedValueOnce(jsonResponse({ sha: 'commit' }, 201))
      .mockResolvedValueOnce(jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)
    const files = [
      { path: 'package.json', content: '{"version":"1.19.0"}' },
      {
        path: 'test/snapshots/termless/cli.native.socket-version.svg',
        content: '<svg>2.1.1-rc.10</svg>',
      },
    ]
    await expect(
      commitViaGithubApi({
        baseTreeSha: 'base',
        branch: 'release',
        parentSha: 'parent',
        message: 'bump',
        files,
        repo: 'fixture/repo',
        token: 'placeholder',
      }),
    ).resolves.toBe('commit')
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      base_tree: 'base',
      tree: files.map(file => ({ ...file, mode: '100644', type: 'blob' })),
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})

describe('upsertPullRequest', () => {
  it('opens a PR when none is open for the branch pair', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(
        jsonResponse({ html_url: 'https://example.test/pr/7', number: 7 }, 201),
      )
    vi.stubGlobal('fetch', fetchMock)
    const pr = await upsertPullRequest(PR_CONFIG)
    expect(pr.number).toBe(7)
    expect(fetchMock.mock.calls[0]![0]).toBe(
      'https://api.example.test/repos/fixture/release-cli/pulls?base=v1.x&head=fixture%3Anpm-publish-v1.5.1&state=open',
    )
    const create = fetchMock.mock.calls[1]!
    expect(create[0]).toBe(
      'https://api.example.test/repos/fixture/release-cli/pulls',
    )
    expect(create[1].method).toBe('POST')
    expect(JSON.parse(create[1].body)).toEqual({
      base: 'v1.x',
      body: 'fixture body',
      head: 'npm-publish-v1.5.1',
      title: 'chore(release): 1.5.1',
    })
  })

  it('refreshes the open PR on a re-run', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse([{ html_url: 'https://example.test/pr/7', number: 7 }]),
      )
      .mockResolvedValueOnce(
        jsonResponse({ html_url: 'https://example.test/pr/7', number: 7 }),
      )
    vi.stubGlobal('fetch', fetchMock)
    const pr = await upsertPullRequest(PR_CONFIG)
    expect(pr.number).toBe(7)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const update = fetchMock.mock.calls[1]!
    expect(update[0]).toBe(
      'https://api.example.test/repos/fixture/release-cli/pulls/7',
    )
    expect(update[1].method).toBe('PATCH')
  })
})

describe('openReleaseBranch', () => {
  const env = { releaseLine: 'v1.x', repo: 'fixture/release-cli', token: 'x' }

  it('leaves an existing branch where it is', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ message: 'exists' }, 422))
    vi.stubGlobal('fetch', fetchMock)
    const branch = await openReleaseBranch({
      env,
      parentSha: 'abc',
      version: '1.5.1',
    })
    expect(branch.created).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![1].method).toBe('POST')
  })

  it('reports a freshly created branch', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({}, 201)))
    const branch = await openReleaseBranch({
      env,
      parentSha: 'abc',
      version: '1.5.1',
    })
    expect(branch.created).toBe(true)
  })
})

function pr(number: number, ref: string, fullName = 'fixture/release-cli') {
  return { head: { ref, repo: { full_name: fullName } }, number }
}

describe('closeSupersededPullRequests', () => {
  const config = {
    apiUrl: 'https://api.example.test',
    base: 'v1.x',
    headPrefix: 'npm-publish-v',
    keepHead: 'npm-publish-v1.6.0',
    repo: 'fixture/release-cli',
    token: 'placeholder',
  }

  it('closes other release PRs and leaves everything else open', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse([
          pr(1, 'npm-publish-v1.5.1'),
          pr(2, 'npm-publish-v1.6.0'),
          pr(3, 'feature/unrelated'),
          pr(4, 'npm-publish-v1.5.2', 'someone/fork'),
        ]),
      )
      .mockImplementation(async () => jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)
    expect(await closeSupersededPullRequests(config)).toEqual([1])
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[1]![0]).toBe(
      'https://api.example.test/repos/fixture/release-cli/pulls/1',
    )
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({
      state: 'closed',
    })
    expect(fetchMock.mock.calls[2]![0]).toBe(
      'https://api.example.test/repos/fixture/release-cli/git/refs/heads/npm-publish-v1.5.1',
    )
    expect(fetchMock.mock.calls[2]![1].method).toBe('DELETE')
  })
})

describe('closing superseded lane preparations', () => {
  it.each([
    ['paired', '1.6.0', [1, 2, 3]],
    ['v2-rc', '2.1.0-rc.1', [2, 3]],
  ] as const)(
    'closes overlapping preparations for %s',
    async (lane, version, expected) => {
      const open = [
        pr(1, 'npm-publish-v1.5.1'),
        {
          ...pr(2, 'npm-publish-v1.5.2'),
          body: releasePullRequestBody('v1.x', '1.5.2', 'paired', '2.1.0-rc.0'),
        },
        pr(3, 'npm-publish-v2.1.0-rc.0'),
        pr(4, 'npm-publish-v3.0.0-rc.0'),
      ]
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(open))
        .mockImplementation(async () => jsonResponse({}))
      vi.stubGlobal('fetch', fetchMock)

      expect(
        await closeSupersededReleasePullRequests(
          {
            branch: `npm-publish-v${version}`,
            created: false,
            env: {
              releaseLine: PR_CONFIG.base,
              repo: PR_CONFIG.repo,
              token: PR_CONFIG.token,
            },
            version,
          },
          lane,
        ),
      ).toEqual(expected)
    },
  )

  it('keeps the open v2-rc PR when refreshing a v1.x release PR', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse([
          pr(1, 'npm-publish-v1.5.1'),
          pr(2, 'npm-publish-v1.6.0'),
          pr(3, 'npm-publish-v2.1.0-rc.0'),
        ]),
      )
      .mockImplementation(async () => jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)

    expect(
      await closeSupersededReleasePullRequests(
        {
          branch: 'npm-publish-v1.6.0',
          created: false,
          env: {
            releaseLine: PR_CONFIG.base,
            repo: PR_CONFIG.repo,
            token: PR_CONFIG.token,
          },
          version: '1.6.0',
        },
        'v1.x',
      ),
    ).toEqual([1])
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})

describe('releasePullRequestBody', () => {
  it('tells the reviewer how to publish from the release line', () => {
    const body = releasePullRequestBody('v1.x', '1.5.1', 'paired')
    expect(body).toContain('1.5.1')
    expect(body).toContain('squash-merge')
    expect(body).toContain('`v1.x`')
    expect(body).toContain('pnpm run approve:npm <stage-id>')
    expect(body).toContain('`release-lane: paired`')
  })

  it.each(['v1.x', 'v2-rc'] as const)(
    'tells reviewers to publish on the %s lane',
    lane => {
      const version = lane === 'v2-rc' ? '2.1.0-rc.0' : '1.5.1'
      const body = releasePullRequestBody('v1.x', version, lane)
      expect(body).toContain(`\`release-lane: ${lane}\``)
      if (lane === 'v2-rc') {
        expect(body).not.toContain('CHANGELOG.md')
      } else {
        expect(body).toContain('CHANGELOG.md')
      }
    },
  )
})
