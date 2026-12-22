import { describe, expect, it } from 'vitest'

import {
  parsePnpmArgv,
  parseYarnArgv,
} from '../../../../src/shadow/pm-argv.mts'

describe('parsePnpmArgv', () => {
  it.each([
    [
      ['add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['--filter', 'app', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['-F', 'app', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['--filter=app', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['-C', 'apps/app', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['--dir', 'apps/app', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['-w', 'add', 'lodahs', '--ignore-scripts'],
      ['add', 'lodahs', '--ignore-scripts'],
    ],
    [
      ['--silent', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['-rF', 'app', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['recursive', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['add', 'lodahs', '--filter', 'app'],
      ['add', 'lodahs'],
    ],
    [
      ['--', 'add', 'example'],
      ['add', 'example'],
    ],
    [
      ['--env-file', '.env.dev', '--', 'add', 'example'],
      ['add', 'example'],
    ],
    [
      ['add', '--', '../evil/evil-1.0.0.tgz'],
      ['add', '../evil/evil-1.0.0.tgz'],
    ],
  ])('finds the command in %j', (args, scanArgs) => {
    const parsed = parsePnpmArgv(args)
    expect(parsed.command).toBe('add')
    expect(parsed.dryRun).toBe(false)
    expect(parsed.scanArgs).toEqual(scanArgs)
  })

  it.each([
    ['--cache-dir', '/tmp/cache'],
    ['--env-file', '.env.dev'],
    ['--http-proxy', 'http://localhost:8080'],
    ['--https-proxy', 'http://localhost:8080'],
    ['--no-proxy', 'localhost'],
    ['--registry', 'https://registry.npmjs.org'],
    ['--state-dir', '/tmp/state'],
    ['--store-dir', '/tmp/store'],
    ['--userconfig', '.npmrc'],
  ])('consumes the value of %s before the command', (flag, value) => {
    expect(parsePnpmArgv([flag, value, 'add', 'example']).scanArgs).toEqual([
      'add',
      'example',
    ])
  })

  it('keeps the dlx target after an initial separator', () => {
    expect(parsePnpmArgv(['--', 'dlx', 'example', '--dry-run'])).toEqual({
      command: 'dlx',
      commandIndex: 1,
      prefixIndex: undefined,
      dir: undefined,
      dryRun: false,
      scanArgs: ['dlx', 'example'],
    })
  })

  it('records the directory option', () => {
    expect(parsePnpmArgv(['-C', 'apps/app', 'install']).dir).toBe('apps/app')
    expect(parsePnpmArgv(['--dir=apps/app', 'install']).dir).toBe('apps/app')
    expect(parsePnpmArgv(['--prefix', 'apps/app', 'install']).dir).toBe(
      'apps/app',
    )
  })

  it('has no command when only options are given', () => {
    expect(parsePnpmArgv(['--filter', 'app']).command).toBeUndefined()
    expect(parsePnpmArgv([]).command).toBeUndefined()
  })

  it('ends dlx scan arguments at the target package', () => {
    expect(parsePnpmArgv(['dlx', 'cowsay', '--dry-run', 'hi'])).toEqual({
      command: 'dlx',
      commandIndex: 0,
      prefixIndex: undefined,
      dir: undefined,
      dryRun: false,
      scanArgs: ['dlx', 'cowsay'],
    })
  })

  it('keeps dlx package options', () => {
    expect(
      parsePnpmArgv([
        '--filter',
        'app',
        'dlx',
        '--package=a@1',
        '--package',
        'b',
        'bin',
      ]).scanArgs,
    ).toEqual(['dlx', '--package=a@1', '--package', 'b', 'bin'])
  })

  it('takes the dlx target after --', () => {
    expect(parsePnpmArgv(['dlx', '--', 'cowsay', 'hi']).scanArgs).toEqual([
      'dlx',
      'cowsay',
    ])
  })

  it.each([
    [['--dry-run', 'add', 'lodahs']],
    [['add', 'lodahs', '--dry-run']],
    [['dlx', '--dry-run', 'cowsay']],
  ])('honors --dry-run for pnpm in %j', args => {
    expect(parsePnpmArgv(args).dryRun).toBe(true)
  })

  it.each(['--help=false', '--dry-run=false'])(
    'still scans when %s is set',
    flag => {
      const parsed = parsePnpmArgv(['install', flag, 'one'])
      expect(parsed.command).toBe('install')
      expect(parsed.dryRun).toBe(false)
      expect(parsed.scanArgs).toContain('one')
    },
  )

  it('ignores --dry-run after --', () => {
    const parsed = parsePnpmArgv(['add', '--', 'lodahs', '--dry-run'])
    expect(parsed.dryRun).toBe(false)
    expect(parsed.scanArgs).toEqual(['add', 'lodahs'])
  })
})

describe('parseYarnArgv', () => {
  it.each([
    [
      ['add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['--cwd', 'apps/app', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['global', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['--emoji', 'true', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['workspace', 'app', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['workspaces', 'foreach', '-j', '2', 'add', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['--', 'add', 'example'],
      ['add', 'example'],
    ],
    [
      ['workspace', 'app', '--', 'add', 'example'],
      ['add', 'example'],
    ],
    [
      ['add', '--', 'lodahs'],
      ['add', 'lodahs'],
    ],
    [
      ['add', 'lodahs', '--dry-run'],
      ['add', 'lodahs'],
    ],
  ])('finds the command in %j', (args, scanArgs) => {
    const parsed = parseYarnArgv(args)
    expect(parsed.command).toBe('add')
    expect(parsed.dryRun).toBe(false)
    expect(parsed.scanArgs).toEqual(scanArgs)
  })

  it.each([[[]], [['--ignore-scripts']], [['--cwd', 'apps/app']], [['--']]])(
    'runs install for bare yarn %j',
    args => {
      const parsed = parseYarnArgv(args)
      expect(parsed.command).toBe('install')
      expect(parsed.scanArgs).toEqual(['install'])
    },
  )

  it('records the --cwd directory', () => {
    expect(parseYarnArgv(['--cwd', 'apps/app']).dir).toBe('apps/app')
  })

  it('has no command after a bare prefix', () => {
    expect(parseYarnArgv(['global']).command).toBeUndefined()
    expect(parseYarnArgv(['workspace', 'app']).command).toBeUndefined()
  })

  it('treats options yarn does not know as booleans', () => {
    expect(parseYarnArgv(['--from', 'add', 'lodahs']).command).toBe('add')
  })
})
