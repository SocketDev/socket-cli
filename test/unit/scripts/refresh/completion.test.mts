import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

import { generateBashCompletion } from '../../../../scripts/refresh/completion.mts'

let complete: Awaited<ReturnType<typeof createCompleter>>
beforeAll(async () => {
  complete = await createCompleter(false)
})

async function createCompleter(native: boolean, cwd = process.cwd()) {
  const script = await generateBashCompletion(native)
  const name = native ? '_socket_sea_completion' : '_socket_completion'
  return (...args: string[]) => {
    return execFileSync(
      'bash',
      [
        '--noprofile',
        '--norc',
        '-c',
        `
      ${script}
      COMP_WORDS=(socket "$@")
      COMP_CWORD=$#
      ${name}
      printf '%s\n' "\${COMPREPLY[@]}"
    `,
        'socket',
        ...args,
      ],
      { cwd, encoding: 'utf8' },
    )
      .trim()
      .split('\n')
      .filter(Boolean)
  }
}

describe.skipIf(process.platform === 'win32')('Bash completion', () => {
  it('offers each registered command and resolves every suggested alias', async () => {
    const { commandsForBuild, rootAliases } = await import(
      '../../../../src/commands.mts'
    )
    const commands = commandsForBuild()
    const choices = complete('')
    expect(choices).toEqual(expect.arrayContaining(Object.keys(commands)))
    for (const name of choices) {
      const alias = rootAliases[name as keyof typeof rootAliases]
      expect(Object.hasOwn(commands, alias?.argv[0] ?? name), name).toBe(true)
    }
  })

  it('keeps npm flags separate from native flags', () => {
    const flags = complete('--')
    expect(flags).toContain('--help-full')
    expect(flags).not.toContain('--help-text')
    expect(flags).not.toContain('--no-interactive')
  })
  it('completes aliases and nested flags', () => {
    expect(complete('organiz')).toContain('organization')
    expect(complete('dependen')).toEqual(['dependencies'])
    expect(complete('repos', 'create', '--home')).toEqual(['--homepage'])
    expect(complete('org', 'dependencies', '--lim')).toEqual(['--limit'])
    expect(complete('wrapper', 'o')).toEqual(['off', 'on'])
    expect(complete('scan', 'create', '--uv')).toEqual(['--uv-members'])
  })
  it('offers native flags, wrappers and joined header values', async () => {
    const native = await createCompleter(true)
    expect(native('--no-i')).toEqual(['--no-interactive'])
    expect(native('car')).toEqual(['cargo'])
    expect(native('patch', 'app')).toEqual(['apply'])
    expect(native('--header', '--no-s')).toEqual(['--no-spinner'])
    expect(native('--header', 'co')).toEqual(['compact'])
    expect(native('--header=co')).toEqual(['--header=compact'])
  })
  it('keeps the command after option values and operands', () => {
    expect(
      complete('scan', 'create', '--repo', 'app', '--branch', 'main', '--uv'),
    ).toEqual(['--uv-members'])
    expect(complete('scan', 'create', 'src', '--uv')).toEqual(['--uv-members'])
    expect(
      complete('scan', 'setup', '--from-python', 'a.json', '--def'),
    ).toEqual(['--default-on-read-error'])
  })
  it('uses the same options for aliases', () => {
    for (const policy of ['license', 'security']) {
      expect(complete('org', policy, '--')).toEqual(
        complete('org', 'policy', policy, '--'),
      )
      expect(complete(policy, '--org')).toContain('--org')
    }
    expect(complete('scan', 'meta', '--org')).toContain('--org')
    expect(complete('scan', 'reachability', '--cwd')).toContain('--cwd')
  })
  it('asks Bash for live paths and filters import files', async ({
    onTestFinished,
  }) => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'socket-complete-'))
    onTestFinished(() => rm(cwd, { recursive: true, force: true }))
    const suggest = await createCompleter(true, cwd)
    await Promise.all([
      mkdir(path.join(cwd, 'pkg one')),
      ...['pkg.txt', 'config.json', 'config.toml', 'config.log'].map(name =>
        writeFile(path.join(cwd, name), ''),
      ),
    ])
    expect(suggest('scan', 'create', '--cwd', 'pkg')).toEqual(['pkg one/'])
    expect(suggest('scan', 'setup', '--from-python', 'config').sort()).toEqual([
      'config.json',
      'config.toml',
    ])
    expect(suggest('scan', 'create', 'pkg.')).toEqual(['pkg.txt'])
    expect(suggest('analytics', '--file', 'config.l')).toEqual(['config.log'])
  })
  it('leaves forwarded arguments alone', () => {
    expect(complete('npm', '--', '--he')).toEqual([])
  })
})
