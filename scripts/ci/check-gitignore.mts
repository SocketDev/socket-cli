import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { isMainModule } from '../lib/is-main-module.mts'
import { runMain } from '../lib/run-main.mts'

export function checkGitignore(root: string): string[] {
  const lines = readFileSync(path.join(root, '.gitignore'), 'utf8').split(
    /\r?\n/u,
  )
  const findings: string[] = []
  const firstPattern = lines.find(line => line && !line.startsWith('#'))
  if (firstPattern !== '*') {
    findings.push(
      '.gitignore must start its rules with * to keep an allowlist.',
    )
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (line.startsWith('!') && !line.startsWith('!/')) {
      findings.push(
        `.gitignore:${i + 1}: Start repository allowlist rules with !/.`,
      )
    }
  }

  const ignored = execFileSync(
    'git',
    [
      'ls-files',
      '-z',
      '--cached',
      '--ignored',
      '--exclude-per-directory=.gitignore',
    ],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\0')
    .filter(Boolean)
  if (ignored.length) {
    findings.push(
      'Add tracked files and their parent directories to the .gitignore allowlist:',
      ...ignored.map(file => `  ${JSON.stringify(file)}`),
    )
  }
  return findings
}

if (isMainModule(import.meta.url)) {
  runMain(
    () => {
      const findings = checkGitignore(process.cwd())
      if (findings.length) {
        throw new Error(findings.join('\n'))
      }
    },
    {
      describe: 'Checks the repository .gitignore allowlist',
      help: 'Usage: node scripts/ci/check-gitignore.mts',
    },
  )
}
