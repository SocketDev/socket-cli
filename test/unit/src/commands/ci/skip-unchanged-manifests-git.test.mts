import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vitest'

import {
  checkCiManifestChanges,
  hasTrackedManifestInputs,
} from '../../../../../src/commands/ci/skip-unchanged-manifests.mts'
import { getPackageFilesForScan } from '../../../../../src/utils/path-resolve.mts'

import type { SocketSdkSuccessResult } from '@socketsecurity/sdk'

const supportedFiles: SocketSdkSuccessResult<'getSupportedFiles'>['data'] = {
  npm: { manifest: { pattern: 'package.json' } },
}

let repo: string
let cwd: string
let baseCommitHash: string

function git(...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Example',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=',
      ...args,
    ],
    { cwd: repo, encoding: 'utf8' },
  ).trim()
}

beforeEach(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), 'ci-scan-root-'))
  cwd = path.join(repo, ' apps', 'web')
  mkdirSync(cwd, { recursive: true })
  git('init', '-q', '-b', 'main')
  writeFileSync(path.join(cwd, 'package.json'), '{}\n')
  git('add', '.')
  git('commit', '-qm', 'Base')
  baseCommitHash = git('rev-parse', 'HEAD')
})

afterEach(() => rmSync(repo, { recursive: true, force: true }))

it.each([
  [' apps/web/**', 'scan'],
  ['package.json', 'skip'],
])('applies %s relative to the scan root', async (exclude, decision) => {
  writeFileSync(path.join(cwd, 'package.json'), '{"name":"fixture"}\n')
  git('commit', '-qam', 'Update manifest')

  const additionalIgnores = [exclude]
  const discovered = await getPackageFilesForScan(['.'], supportedFiles, {
    additionalIgnores,
    cwd,
  })
  expect(discovered.map(file => path.relative(cwd, file))).toEqual(
    decision === 'skip' ? [] : ['package.json'],
  )
  expect(
    await checkCiManifestChanges({
      additionalIgnores,
      baseCommitHash,
      cwd,
      supportedFiles,
    }),
  ).toMatchObject({ decision })
})

it('does not treat an empty scan file set as tracked manifest input', async () => {
  await expect(hasTrackedManifestInputs(cwd, [])).resolves.toBe(false)
})

it('still detects configuration changes outside the scan root', async () => {
  git('config', 'diff.relative', 'true')
  writeFileSync(path.join(repo, 'socket.yml'), '{}\n')
  writeFileSync(path.join(cwd, 'index.js'), 'export {}\n')
  git('add', '.')
  git('commit', '-qm', 'Update scan configuration')

  expect(
    await checkCiManifestChanges({
      additionalIgnores: ['package.json'],
      baseCommitHash,
      cwd,
      supportedFiles,
    }),
  ).toEqual({ decision: 'scan', reason: 'scan-configuration-changed' })
})

it.skipIf(process.platform === 'win32')(
  'preserves literal escape characters when checking exclusions',
  async () => {
    const directory = path.join(cwd, 'vendor\u001b[0m')
    mkdirSync(directory)
    const manifest = path.join(directory, 'package.json')
    writeFileSync(manifest, '{}\n')
    git('add', '.')
    git('commit', '-qm', 'Add manifest')

    const additionalIgnores = ['vendor/**']
    expect(
      await getPackageFilesForScan(['.'], supportedFiles, {
        additionalIgnores,
        cwd,
      }),
    ).toContain(manifest)

    expect(
      await checkCiManifestChanges({
        additionalIgnores,
        baseCommitHash,
        cwd,
        supportedFiles,
      }),
    ).toEqual({ decision: 'scan', reason: 'supported-manifest-changed' })
  },
)
