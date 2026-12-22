import { execFileSync } from 'node:child_process'

import { afterEach, expect, it, vi } from 'vitest'

import {
  npmSource,
  verifyBuild,
} from '../../../../scripts/release/provenance.mts'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))

const repo = 'SocketDev/socket-cli'
const sha = 'a'.repeat(40)

afterEach(() => vi.resetAllMocks())

it('checks each reused file against the original run, signer and tag commit', () => {
  const gh = vi.mocked(execFileSync)
  const result = (run: string) =>
    JSON.stringify([
      {
        verificationResult: {
          signature: {
            certificate: {
              runInvocationURI: `https://github.com/${repo}/actions/runs/${run}/attempts/2`,
            },
          },
        },
      },
    ])
  gh.mockReturnValueOnce(result('42')).mockReturnValueOnce(result('420'))
  expect(verifyBuild('package.tgz', repo, sha, '42')).toEqual(['42'])
  expect(gh).toHaveBeenCalledWith(
    'gh',
    [
      'attestation',
      'verify',
      'package.tgz',
      '--repo',
      repo,
      '--signer-workflow',
      `${repo}/.github/workflows/publish-npm.yml`,
      '--source-ref',
      'refs/heads/v1.x',
      '--source-digest',
      sha,
      '--format',
      'json',
    ],
    { encoding: 'utf8' },
  )
  expect(() => verifyBuild('other.tgz', repo, sha, '42')).toThrow(
    'Missing build proof',
  )
})

it('explains recovery for old builds without issuing a new proof', () => {
  const gh = vi.mocked(execFileSync)
  gh.mockImplementation(() => {
    throw new Error('No attestations')
  })
  expect(() => verifyBuild('reserved.tgz', repo, sha, '42')).toThrow(
    'keep the reserved tag and prepare the next version',
  )
  expect(() => verifyBuild('published.tgz', repo, sha)).toThrow(
    'Recover the original signed build record',
  )
})

it('reads the exact scoped package and workflow from npm', () => {
  const predicateType = 'https://slsa.dev/provenance/v1'
  const statement = {
    predicateType,
    subject: [
      {
        name: 'pkg:npm/%40socketsecurity/cli@1.0.0',
        digest: { sha512: 'b'.repeat(128) },
      },
    ],
    predicate: {
      buildDefinition: {
        externalParameters: {
          workflow: {
            repository: `https://github.com/${repo}`,
            ref: 'refs/heads/v1.x',
            path: '.github/workflows/publish-npm.yml',
          },
        },
        resolvedDependencies: [{ digest: { gitCommit: sha } }],
      },
    },
  }
  const proof = {
    attestations: [
      {
        predicateType,
        bundle: {
          dsseEnvelope: {
            payload: Buffer.from(JSON.stringify(statement)).toString('base64'),
          },
        },
      },
    ],
  }
  const spec = '@socketsecurity/cli@1.0.0'
  expect(npmSource(proof, repo, spec).commit).toBe(sha)
  expect(() => npmSource(proof, repo, 'socket@1.0.0')).toThrow()
  expect(() => npmSource(proof, 'other/repo', spec)).toThrow()
  expect(() => npmSource({ attestations: [] }, repo, spec)).toThrow()
})
