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

  it('keeps nullable flags and converts single-item lists', () => {
    expect(
      parseSocketConfig(`
      version: ["2"]
      projectIgnorePaths: [123, true, null]
      issueRules: {a: 0, b: ["true"], c: null, d: wrong}
      githubApp: {enabled: "", projectReportsEnabled: "false", ignoreUsers: bot}
    `),
    ).toEqual({
      version: 2,
      projectIgnorePaths: ['123', 'true', ''],
      issueRules: { a: false, b: true, c: false },
      githubApp: {
        enabled: null,
        projectReportsEnabled: false,
        ignoreUsers: ['bot'],
      },
    })
  })

  it('rejects a bad legacy rule and drops only the bad rule in v2', () => {
    expect(() => parseSocketConfig('issues: {bad: wrong}')).toThrow(
      'Invalid config definition',
    )
    expect(
      parseSocketConfig('version: 2\nissueRules: {bad: wrong, good: 1}')
        .issueRules,
    ).toEqual({ good: true })
  })

  it('preserves nullable flag coercion in versionless files', () => {
    expect(parseSocketConfig('enabled: [false]').githubApp.enabled).toBeNull()
    expect(() => parseSocketConfig('enabled: [true]')).toThrow(
      'Invalid config definition',
    )
    expect(parseSocketConfig('issues: false').issueRules).toEqual({})
  })

  it.each(['enabled', 'version: 2\ngithubApp:\n  enabled'])(
    'keeps null and [null] distinct for %s',
    key => {
      expect(parseSocketConfig(`${key}: null`).githubApp.enabled).toBeNull()
      expect(parseSocketConfig(`${key}: [null]`).githubApp.enabled).toBe(false)
    },
  )

  it('accepts null but rejects [null] for legacy issues', () => {
    expect(parseSocketConfig('issues: null').issueRules).toEqual({})
    expect(() => parseSocketConfig('issues: [null]')).toThrow(
      'Invalid config definition',
    )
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

  it('reports a missing version before invalid fields', () => {
    expect(() => parseSocketConfig('issueRules: null')).toThrow(
      expect.objectContaining({
        validationErrors: [
          expect.objectContaining({
            keyword: 'required',
            params: { missingProperty: 'version' },
          }),
          expect.objectContaining({ instancePath: '/issueRules' }),
        ],
      }),
    )
  })

  it.each(['"Infinity"', '2.5'])('rejects version %s', version => {
    expect(() => parseSocketConfig(`version: ${version}`)).toThrow(
      expect.objectContaining({
        validationErrors: [
          expect.objectContaining({
            instancePath: '/version',
            message: 'must be integer',
          }),
        ],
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
          {
            instancePath: '/githubApp/enabled',
            keyword: 'type',
            message: 'must be boolean',
            params: { type: 'boolean' },
            schemaPath: '#/properties/githubApp/properties/enabled/type',
          },
        ],
      }),
    )
  })
})
