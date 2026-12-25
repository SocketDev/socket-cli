import { expect, it } from 'vitest'

import {
  scanDefaults,
  setupAnswer,
  setupFields,
  setupSteps,
} from '../../../../../src/utils/terminal/scan-setup.mts'

const api = 'https://api.github.com'

it('defines each prompt once and skips the repo list only for all GitHub repos', () => {
  const local = ['repo', 'workspace', 'branch', 'autoManifest', 'report']
  const github = ['all', 'repos', 'githubApiUrl', 'orgGithub']
  expect(setupFields('create', true)).toEqual(local)
  expect(setupFields('github', false)).toEqual(github)
  expect(setupFields('github', true)).toEqual([
    'all',
    'githubApiUrl',
    'orgGithub',
  ])
  expect(setupSteps.map(step => step.key)).toEqual([
    'command',
    ...local,
    ...github,
    'review',
  ])
})

it('keeps a skipped list, drops the default server and leaves the old file intact', () => {
  const old = {
    repos: 'saved',
    githubApiUrl: 'https://github.example.org',
    all: false,
  }
  const answers = {
    all: 'yes',
    repos: 'hidden',
    githubApiUrl: api,
    orgGithub: ' org ',
  }
  expect(scanDefaults('github', answers, api, old)).toEqual({
    all: true,
    repos: 'saved',
    orgGithub: 'org',
  })
  expect(old).toEqual({
    repos: 'saved',
    githubApiUrl: 'https://github.example.org',
    all: false,
  })
  expect(
    scanDefaults(
      'github',
      { all: 'no', repos: ' ', githubApiUrl: old.githubApiUrl },
      api,
      old,
    ),
  ).toEqual({ all: false, githubApiUrl: old.githubApiUrl })
})

it('keeps an explicit no distinct from an unset flag', () => {
  expect([true, false, undefined, 'repo'].map(setupAnswer)).toEqual([
    'yes',
    'no',
    '',
    'repo',
  ])
  expect(
    scanDefaults(
      'create',
      { autoManifest: 'no', report: '', repo: ' app ', branch: '   ' },
      api,
      { report: true, branch: 'main', workspace: 'keep' },
    ),
  ).toEqual({ repo: 'app', autoManifest: false, workspace: 'keep' })
})
