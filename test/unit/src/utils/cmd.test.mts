import { describe, expect, it } from 'vitest'

import {
  cmdFlagValueToArray,
  cmdFlagsToString,
  cmdPrefixMessage,
  filterFlags,
  getConfigFlag,
  isAddCommand,
  isConfigFlag,
  isHelpFlag,
  isNpmLockfileScanCommand,
  isPnpmLockfileScanCommand,
  isYarnLockfileScanCommand,
} from '../../../../src/utils/cmd.mts'

describe('command argument formatting', () => {
  it('flattens comma-separated values and nested arrays while ignoring other types', () => {
    expect(
      cmdFlagValueToArray([' alpha, beta', ['gamma,delta', 4], undefined]),
    ).toEqual(['alpha', 'beta', 'gamma', 'delta'])
    expect(cmdFlagValueToArray(' , ')).toEqual([])
    expect(cmdFlagValueToArray(12)).toEqual([])
  })

  it('pairs long flags with plain values but leaves flags and positionals in order', () => {
    expect(
      cmdFlagsToString([
        ' socket',
        '--registry',
        ' https://registry.test ',
        '--quiet',
        '-q',
        '--tag',
        '--next',
      ]),
    ).toBe('socket --registry=https://registry.test --quiet -q --tag --next')
  })

  it('adds a command prefix only when the command name is present', () => {
    expect(cmdPrefixMessage('install', 'starting')).toBe('install: starting')
    expect(cmdPrefixMessage('', 'starting')).toBe('starting')
  })
})

describe('Socket flag filtering', () => {
  it('removes parsed long, short, negated, and assignment forms while retaining exceptions', () => {
    const flags = {
      quiet: { type: 'boolean', shortFlag: 'q' },
      outputDir: { type: 'string', shortFlag: 'o' },
      spinner: { type: 'boolean' },
      banner: { type: 'boolean' },
      header: { type: 'boolean' },
    }

    expect(
      filterFlags(
        [
          'install',
          '--quiet',
          '-q',
          '--output-dir',
          'build',
          '-o',
          'dist',
          '--output-dir=other',
          '--no-spinner',
          '--no-banner',
          '--no-header',
          '--third-party',
        ],
        flags,
        ['--output-dir'],
      ),
    ).toEqual([
      'install',
      '--output-dir',
      'build',
      '--output-dir=other',
      '--third-party',
    ])
  })

  it('keeps an exception that takes a value when the value is the final argument', () => {
    expect(
      filterFlags(
        ['--output-dir'],
        {
          outputDir: { type: 'string' },
        },
        ['--output-dir'],
      ),
    ).toEqual(['--output-dir'])
  })
})

describe('command and lockfile classification', () => {
  it('recognizes config and help flags in both supported forms', () => {
    expect(getConfigFlag(['install', '--config', 'socket.json'])).toBe(
      'socket.json',
    )
    expect(getConfigFlag(['--config=custom.json'])).toBe('custom.json')
    expect(getConfigFlag(['--other'])).toBeUndefined()
    expect(isConfigFlag('--config')).toBe(true)
    expect(isConfigFlag('--config=custom.json')).toBe(true)
    expect(isConfigFlag('--config-file')).toBe(false)
    expect(isHelpFlag('-h')).toBe(true)
    expect(isHelpFlag('--help')).toBe(true)
    expect(isHelpFlag('--helpful')).toBe(false)
  })

  it('classifies package-manager install commands without crossing ecosystems', () => {
    expect(isAddCommand('add')).toBe(true)
    expect(isAddCommand('install')).toBe(false)
    expect(
      ['install', 'i', 'ci', 'update'].every(isNpmLockfileScanCommand),
    ).toBe(true)
    expect(isNpmLockfileScanCommand('up')).toBe(false)
    expect(
      ['install', 'i', 'update', 'up'].every(isPnpmLockfileScanCommand),
    ).toBe(true)
    expect(isPnpmLockfileScanCommand('ci')).toBe(false)
    expect(
      ['install', 'up', 'upgrade', 'upgrade-interactive'].every(
        isYarnLockfileScanCommand,
      ),
    ).toBe(true)
    expect(isYarnLockfileScanCommand('update')).toBe(false)
  })
})
