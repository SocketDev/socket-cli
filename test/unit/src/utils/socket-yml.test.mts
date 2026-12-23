import { describe, expect, it } from 'vitest'

import { parseSocketConfig } from '../../../../src/utils/socket-yml/parse.mts'

describe('socket.yml', () => {
  it('moves old settings under githubApp and keeps explicit false values', () => {
    expect(
      parseSocketConfig(`
      ignore: vendor
      issues: {example: "false"}
      enabled: false
      beta: false
    `),
    ).toEqual({
      version: 2,
      projectIgnorePaths: ['vendor'],
      issueRules: { example: false },
      githubApp: {
        enabled: false,
        projectReportsEnabled: true,
        pullRequestAlertsEnabled: true,
      },
    })
  })

  it('rejects unknown keys in versionless files', () => {
    expect(() => parseSocketConfig('ignore: vendor\nunknown: true')).toThrow(
      'Invalid config definition',
    )
  })

  it('converts v2 values and drops invalid rules and unknown keys', () => {
    expect(
      parseSocketConfig(`
      version: "2"
      projectIgnorePaths: vendor
      issueRules: {keep: "false", drop: invalid}
      githubApp: {enabled: null, ignoreUsers: bot, extra: true}
      extra: true
    `),
    ).toEqual({
      version: 2,
      projectIgnorePaths: ['vendor'],
      issueRules: { keep: false },
      githubApp: { enabled: null, ignoreUsers: ['bot'] },
    })
  })

  it('applies fresh defaults for each v2 file', () => {
    const first = parseSocketConfig('version: 2')
    first.projectIgnorePaths.push('vendor')
    first.issueRules['example'] = false
    first.githubApp.enabled = false
    expect(parseSocketConfig('version: 2')).toEqual({
      version: 2,
      projectIgnorePaths: [],
      issueRules: {},
      githubApp: {},
    })
  })

  it('preserves the YAML error when the file is malformed', () => {
    expect(() => parseSocketConfig('ignore: [')).toThrow(
      expect.objectContaining({
        message: 'Error when parsing socket.yml config',
        cause: expect.any(Error),
      }),
    )
  })

  it('reports all invalid fields in a versioned file', () => {
    expect(() =>
      parseSocketConfig('version: bad\ngithubApp: {enabled: bad}'),
    ).toThrow(
      expect.objectContaining({
        message: 'Invalid config definition',
        validationErrors: [
          expect.objectContaining({ instancePath: '/version' }),
          expect.objectContaining({ instancePath: '/githubApp/enabled' }),
        ],
      }),
    )
  })
})
