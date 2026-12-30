import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  computeForwardedArgs,
  isForwardedArg,
  renderCheckSummary,
  snapshotDirtyTree,
  treeMutationDelta,
} from '../../../scripts/check.mts'
import {
  escalatesForScope,
  fixScopeReminder,
  getModifiedFiles,
  getStagedFiles,
  isScopeFlag,
  listWorkspaceFiles,
  resolveExplicitFiles,
  resolveScopeMode,
  touchesEscalationPath,
  zeroScopeNotice,
} from '../../../scripts/lib/scope.mts'
import { renderLintSummary } from '../../../scripts/lint.mts'

describe('resolveScopeMode', () => {
  it('defaults to the modified scope', () => {
    expect(resolveScopeMode([])).toBe('modified')
    expect(resolveScopeMode(['--modified'])).toBe('modified')
    expect(resolveScopeMode(['--changed'])).toBe('modified')
  })

  it('lets --all win over every other flag', () => {
    expect(resolveScopeMode(['--staged', '--all'])).toBe('all')
  })

  it('lets --staged win over the default', () => {
    expect(resolveScopeMode(['--staged', '--modified'])).toBe('staged')
  })
})

describe('isScopeFlag', () => {
  it('recognizes every scope flag', () => {
    for (const flag of ['--all', '--changed', '--modified', '--staged']) {
      expect(isScopeFlag(flag)).toBe(true)
    }
  })

  it('rejects anything else', () => {
    expect(isScopeFlag('--fix')).toBe(false)
  })
})

describe('resolveExplicitFiles', () => {
  it('keeps positional paths and drops flags', () => {
    expect(
      resolveExplicitFiles(['--fix', 'src/a.mts', '--all', 'src/b.mts']),
    ).toEqual(['src/a.mts', 'src/b.mts'])
  })

  it('is empty for a flags-only argv', () => {
    expect(resolveExplicitFiles(['--all', '--quiet'])).toEqual([])
  })
})

describe('touchesEscalationPath', () => {
  it('escalates on a config, a tsconfig, the lockfile, or a script', () => {
    expect(touchesEscalationPath(['.config/rolldown.base.config.mjs'])).toBe(
      true,
    )
    expect(touchesEscalationPath(['tsconfig.json'])).toBe(true)
    expect(touchesEscalationPath(['.gitignore'])).toBe(true)
    expect(touchesEscalationPath(['pnpm-lock.yaml'])).toBe(true)
    expect(touchesEscalationPath(['scripts/lint.mts'])).toBe(true)
    expect(touchesEscalationPath(['package.json'])).toBe(true)
    expect(touchesEscalationPath(['biome.json'])).toBe(true)
  })

  it('leaves an ordinary source edit alone', () => {
    expect(touchesEscalationPath(['src/cli.mts', 'test/utils.mts'])).toBe(false)
  })

  it('normalizes Windows separators before matching', () => {
    expect(touchesEscalationPath(['scripts\\lint.mts'])).toBe(true)
  })
})

describe('escalatesForScope', () => {
  it('escalates a modified-scope run that touches a config', () => {
    expect(escalatesForScope('modified', ['tsconfig.json'])).toBe(true)
  })

  it('never escalates the staged scope, so pre-commit stays fast', () => {
    expect(escalatesForScope('staged', ['tsconfig.json'])).toBe(false)
  })
})

describe('zeroScopeNotice', () => {
  it('says the run is not a pass and names the whole-tree command', () => {
    const notice = zeroScopeNotice('modified', 'lint')
    expect(notice).toContain('0 files checked — this is NOT a pass.')
    expect(notice).toContain('Scope MODIFIED')
    expect(notice).toContain('pnpm run lint --all')
  })
})

describe('fixScopeReminder', () => {
  it('warns that the repo-wide backlog is untouched', () => {
    const reminder = fixScopeReminder('staged')
    expect(reminder).toContain('STAGED files only')
    expect(reminder).toContain('pnpm run fix --all')
  })
})

describe('renderLintSummary', () => {
  it('is empty when every lane passed', () => {
    expect(
      renderLintSummary([{ code: 0, name: 'oxlint', skipped: false }]),
    ).toBe('')
  })

  it('ignores a skipped lane', () => {
    expect(renderLintSummary([{ code: 1, name: 'biome', skipped: true }])).toBe(
      '',
    )
  })

  it('names each failing lane on its own line', () => {
    const summary = renderLintSummary([
      { code: 0, name: 'oxlint', skipped: false },
      { code: 1, name: 'biome', skipped: false },
      { code: 2, name: 'eslint', skipped: false },
    ])
    expect(summary.split('\n')).toEqual([
      '[lint] 2 of 3 lane(s) failed:',
      '  biome exited 1',
      '  eslint exited 2',
    ])
  })
})

describe('isForwardedArg', () => {
  it('forwards the scope flags, --fix, and --quiet', () => {
    expect(isForwardedArg('--all')).toBe(true)
    expect(isForwardedArg('--fix')).toBe(true)
    expect(isForwardedArg('--quiet')).toBe(true)
  })

  it('keeps everything else out of the lint step', () => {
    expect(isForwardedArg('--describe')).toBe(false)
    expect(isForwardedArg('src/a.mts')).toBe(false)
  })
})

describe('computeForwardedArgs', () => {
  it('keeps only the forwarded flags, in order', () => {
    expect(
      computeForwardedArgs(['--all', '--release', '--fix', 'src/a.mts']),
    ).toEqual(['--all', '--fix'])
  })
})

describe('Git paths used by scoped checks', () => {
  it('preserves Unicode and passes through Git failures', async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'socket-check-scope-'))
    const filename = 'café.mts'
    try {
      expect(() => getModifiedFiles(cwd)).toThrow('Could not read Git paths')
      execFileSync('git', ['init', '-q'], { cwd })
      execFileSync('git', ['config', 'core.quotePath', 'true'], { cwd })
      await writeFile(path.join(cwd, filename), 'export const value = 1\n')
      execFileSync('git', ['add', '--', filename], { cwd })
      expect(getStagedFiles(cwd)).toHaveLength(1)
      expect(getStagedFiles(cwd)[0]?.normalize()).toBe(filename)
      expect(listWorkspaceFiles(cwd)[0]?.normalize()).toBe(filename)
    } finally {
      await rm(cwd, { force: true, recursive: true })
    }
  })
})

describe('treeMutationDelta', () => {
  it('fails if Git cannot snapshot an existing working tree', async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'socket-check-tree-'))
    try {
      await expect(snapshotDirtyTree(cwd)).resolves.toBeUndefined()
      execFileSync('git', ['init', '-q'], { cwd })
      await writeFile(path.join(cwd, '.git', 'index'), 'invalid index')
      await expect(snapshotDirtyTree(cwd)).rejects.toThrow(
        'Could not snapshot the Git working tree',
      )
    } finally {
      await rm(cwd, { force: true, recursive: true })
    }
  })

  it('excludes unchanged dirty files and reports new and restored paths', () => {
    const before = new Map([
      ['a.mts', 'same'],
      ['restored.mts', 'dirty'],
    ])
    const after = new Map([
      ['a.mts', 'same'],
      ['b.mts', 'new'],
    ])
    expect(treeMutationDelta(before, after)).toEqual(['restored.mts', 'b.mts'])
  })

  it('reports another edit to a file that was already dirty', async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'socket-check-tree-'))
    const file = path.join(cwd, 'example.mts')
    try {
      execFileSync('git', ['init', '-q'], { cwd })
      await writeFile(file, 'export const value = 1\n')
      execFileSync('git', ['add', '--', 'example.mts'], { cwd })
      await writeFile(file, 'export const value = 2\n')
      const before = await snapshotDirtyTree(cwd)
      await writeFile(file, 'export const value = 3\n')
      const after = await snapshotDirtyTree(cwd)

      expect(
        treeMutationDelta(before ?? new Map(), after ?? new Map()),
      ).toEqual(['example.mts'])
    } finally {
      await rm(cwd, { force: true, recursive: true })
    }
  })
})

describe('renderCheckSummary', () => {
  it('is empty when every step passed', () => {
    expect(renderCheckSummary([{ label: 'lint', ok: true, output: '' }])).toBe(
      '',
    )
  })

  it('names each failing step on its own line', () => {
    const summary = renderCheckSummary([
      { label: 'lint', ok: false, output: '' },
      { label: 'tsc:src', ok: true, output: '' },
      { label: 'tsc:scripts', ok: false, output: '' },
    ])
    expect(summary.split('\n')).toEqual([
      '[check] 2 of 3 step(s) failed:',
      '  lint',
      '  tsc:scripts',
    ])
  })
})
