import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  closeSupersededReleasePullRequests,
  openReleaseBranch,
  releasePullRequestBody,
  requireReleaseLane,
} from '../../../../scripts/release/release-branch.mts'

import { PR_CONFIG, jsonResponse, pr } from '../../../utils/release-github.mts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('requireReleaseLane', () => {
  it.each([undefined, '', 'preview', 'v2-rc-extra'])(
    'rejects invalid lane %s',
    lane => {
      expect(() => requireReleaseLane(lane)).toThrow(/Unknown release lane/)
    },
  )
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
    const body = releasePullRequestBody('v1.x', '1.5.1', 'paired', '2.1.0-rc.0')
    const pkg = '[`socket`](https://www.npmjs.com/package/socket)'
    expect(body).toContain(
      `Prepares ${pkg}\`@1.5.1\` and ${pkg}\`@2.1.0-rc.0\` for npm.`,
    )
    expect(body).toContain('`publish-npm.yml`')
    expect(body).toContain('`mode: publish`')
    expect(body).toContain('`dry-run: false`')
    expect(body).toContain(
      'Approve the RC launcher after its platform packages.',
    )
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
        expect(body).toContain('`CHANGELOG.md`')
        expect(body).not.toContain('Approve the RC launcher')
      }
    },
  )
})
