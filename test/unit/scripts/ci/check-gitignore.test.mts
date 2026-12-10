import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { checkGitignore } from '../../../../scripts/ci/check-gitignore.mts'

const directories: string[] = []

function fixture(ignore: string): string {
  const root = mkdtempSync(path.join(tmpdir(), 'socket-gitignore-'))
  directories.push(root)
  execFileSync('git', ['init', '--quiet', '--template='], { cwd: root })
  writeFileSync(path.join(root, '.gitignore'), ignore)
  writeFileSync(path.join(root, 'tracked file.mts'), '')
  writeFileSync(path.join(root, 'generated.mts'), '')
  execFileSync(
    'git',
    ['add', '--force', '--', '.gitignore', 'tracked file.mts'],
    { cwd: root },
  )
  return root
}

afterEach(() => {
  for (const root of directories.splice(0)) {
    rmSync(root, { force: true, recursive: true })
  }
})

describe('repository .gitignore allowlist', () => {
  it('allows tracked files and leaves untracked generated files ignored', () => {
    expect(
      checkGitignore(fixture('# comment\n*\n!/.gitignore\n!/tracked*.mts\n')),
    ).toEqual([])
  })

  it('reports force-added files that the allowlist still ignores', () => {
    expect(checkGitignore(fixture('*\n!/.gitignore\n'))).toEqual([
      'Add tracked files and their parent directories to the .gitignore allowlist:',
      '  "tracked file.mts"',
    ])
  })

  it('requires the parent directory for a file glob to take effect', () => {
    const root = fixture('*\n!/.gitignore\n!/tracked*.mts\n!/src/*.mts\n')
    mkdirSync(path.join(root, 'src'))
    writeFileSync(path.join(root, 'src', 'entry.mts'), '')
    execFileSync('git', ['add', '--force', '--', 'src/entry.mts'], {
      cwd: root,
    })
    expect(checkGitignore(root)).toContain('  "src/entry.mts"')

    writeFileSync(
      path.join(root, '.gitignore'),
      '*\n!/.gitignore\n!/tracked*.mts\n!/src/\n!/src/*.mts\n',
    )
    expect(checkGitignore(root)).toEqual([])
  })

  it('requires the default ignore and anchored allowlist patterns', () => {
    expect(checkGitignore(fixture('!*.mts\n'))).toEqual([
      '.gitignore must start its rules with * to keep an allowlist.',
      '.gitignore:1: Start repository allowlist rules with !/.',
    ])
  })
})
