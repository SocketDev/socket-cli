#!/usr/bin/env node
/**
 * @file The unified check runner: lint plus type check, aggregated. Both steps
 *   always run, so one invocation surfaces every failure instead of one per
 *   rerun, and the run ends with a one-line-per-step verdict naming exactly
 *   what failed.
 *
 *   Scope flags are forwarded to the lint step, so `pnpm run check --all` runs
 *   a full-workspace lint rather than the default modified-only scope. The type
 *   check does not take a scope: tsgo reads the whole program, so it is always
 *   a full check.
 *
 *   Read-only contract: a run without `--fix` must not touch the working tree.
 *   The tree is snapshotted before and after, and a step that wrote to a
 *   tracked file fails the run naming the paths. A check that quietly rewrites
 *   a tracked file drifts the repo and hard-fails a later gate.
 *
 *   Usage:
 *     node scripts/check.mts [--all|--staged|--modified] [--fix] [--quiet]
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readlink } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { isMainModule } from './lib/is-main-module.mts'
import { REPO_ROOT, laneEnv } from './lib/linters.mts'
import { runMain } from './lib/run-main.mts'
import { isScopeFlag } from './lib/scope.mts'

import type { ScriptMeta } from './lib/run-main.mts'

/** One step's outcome: its label, verdict, and full captured output. */
export interface StepResult {
  readonly label: string
  readonly ok: boolean
  readonly output: string
}

/** A step spawns its subprocess and resolves a {@link StepResult}. */
export type CheckStep = () => Promise<StepResult>

/**
 * True when `arg` is one of the flags `check` hands to the lint step: a scope
 * flag, `--fix`, or `--quiet`. Everything else stays here. Pure.
 */
export function isForwardedArg(arg: string): boolean {
  return arg === '--fix' || arg === '--quiet' || isScopeFlag(arg)
}

/** The subset of `argv` the lint step receives. Pure — exported for tests. */
export function computeForwardedArgs(argv: readonly string[]): string[] {
  return argv.filter(isForwardedArg)
}

/**
 * Run `command` with `args`, capturing stdout and stderr so the runner can
 * print each step's block atomically. Concurrent steps would otherwise
 * interleave their streams into noise. Never rejects: the runner aggregates
 * verdicts and must not have to catch.
 */
export function runStep(
  label: string,
  command: string,
  args: readonly string[],
): Promise<StepResult> {
  return new Promise<StepResult>(resolve => {
    const child = spawn(command, [...args], {
      cwd: REPO_ROOT,
      env: laneEnv(),
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      output += chunk
    })
    child.stderr?.on('data', (chunk: string) => {
      output += chunk
    })
    child.on('error', (e: Error) => {
      resolve({
        label,
        ok: false,
        output: `${output}${label} did not start: ${e.message}\n`,
      })
    })
    child.on('close', (code: number | null) => {
      resolve({ label, ok: code === 0, output })
    })
  })
}

async function workingFileSignature(filename: string): Promise<string> {
  try {
    const stat = await lstat(filename)
    if (stat.isSymbolicLink()) {
      return `${stat.mode}:${await readlink(filename)}`
    }
    if (!stat.isFile()) {
      return String(stat.mode)
    }
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(filename)) {
      hash.update(chunk)
    }
    return `${stat.mode}:${hash.digest('hex')}`
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 'missing'
    }
    throw error
  }
}

/** Capture status, index and working-tree contents for each changed path. */
export async function snapshotDirtyTree(
  root = REPO_ROOT,
): Promise<ReadonlyMap<string, string> | undefined> {
  const gitOptions = {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  } as const
  const status = spawnSync(
    'git',
    ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'],
    gitOptions,
  )
  if (status.status !== 0) {
    if (
      (status.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
    ) {
      return undefined
    }
    if (!status.error) {
      const workspace = spawnSync(
        'git',
        ['rev-parse', '--is-inside-work-tree'],
        gitOptions,
      )
      if (workspace.status !== 0 || workspace.stdout.trim() !== 'true') {
        return undefined
      }
    }
    throw new Error(
      'Could not snapshot the Git working tree during the check.',
      { cause: status.error ?? status.stderr.trim() },
    )
  }
  const snapshot = new Map<string, string>()
  if (!status.stdout) {
    return snapshot
  }
  const index = spawnSync('git', ['ls-files', '--stage', '-z'], gitOptions)
  if (index.status !== 0) {
    throw new Error('Could not snapshot the Git index during the check.', {
      cause: index.error ?? index.stderr.trim(),
    })
  }
  const indexEntries = new Map<string, string>()
  for (const entry of index.stdout.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t')
    const filename = entry.slice(tab + 1)
    indexEntries.set(
      filename,
      (indexEntries.get(filename) ?? '') + entry.slice(0, tab),
    )
  }
  for (const entry of status.stdout.split('\0').filter(Boolean)) {
    const filename = entry.slice(3)
    const staged = indexEntries.get(filename) ?? ''
    // Hash one stream at a time to bound file descriptors and memory.
    // eslint-disable-next-line no-await-in-loop
    const contents = await workingFileSignature(path.join(root, filename))
    snapshot.set(filename, `${entry.slice(0, 2)}:${staged}:${contents}`)
  }
  return snapshot
}

export function treeMutationDelta(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] {
  const paths = new Set([...before.keys(), ...after.keys()])
  return [...paths].filter(
    filename => before.get(filename) !== after.get(filename),
  )
}

/**
 * The aggregate verdict for a finished run, or an empty string when every step
 * passed. Pure — exported for tests.
 */
export function renderCheckSummary(results: readonly StepResult[]): string {
  const failed = results.filter(r => !r.ok)
  if (!failed.length) {
    return ''
  }
  return [
    `[check] ${failed.length} of ${results.length} step(s) failed:`,
    ...failed.map(r => `  ${r.label}`),
  ].join('\n')
}

/**
 * The step list: the scoped lint runner, then the full type check. Both are
 * spawned through this process's own Node binary or the repo's local bin dir,
 * never a globally installed copy.
 */
export function buildSteps(forwardedArgs: readonly string[]): CheckStep[] {
  return [
    () =>
      runStep('workflow-actions', process.execPath, [
        'scripts/ci/check-actions.mts',
      ]),
    () => runStep('assets', process.execPath, ['scripts/assets/run.mts']),
    () =>
      runStep('coana-release', process.execPath, [
        'scripts/release/coana/check.mts',
      ]),
    () =>
      runStep('lint', process.execPath, ['scripts/lint.mts', ...forwardedArgs]),
    () => runStep('tsc:src', 'tsgo', []),
    () =>
      runStep('tsc:scripts', 'tsgo', [
        '--project',
        '.config/tsconfig.scripts.json',
      ]),
  ]
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const forwardedArgs = computeForwardedArgs(argv)
  const isFix = forwardedArgs.includes('--fix')
  const steps = buildSteps(forwardedArgs)

  const before = isFix ? undefined : await snapshotDirtyTree()

  const emit = (result: StepResult): void => {
    if (result.output) {
      process.stdout.write(
        result.output.endsWith('\n') ? result.output : `${result.output}\n`,
      )
    }
  }

  let results: StepResult[]
  if (isFix) {
    // Fix steps mutate, so they run serially and stop at the first failure:
    // order matters and concurrent writers would race the same files.
    results = []
    for (const step of steps) {
      // eslint-disable-next-line no-await-in-loop -- serial fixer chain: order matters and concurrent writes would race
      const result = await step()
      emit(result)
      results.push(result)
      if (!result.ok) {
        break
      }
    }
  } else {
    // Read-only steps run concurrently — the tree guard below proves they do
    // not write, so there is no race — and none of them short-circuits the
    // others, so one pass reports every failure.
    results = await Promise.all(steps.map(step => step()))
    for (const result of results) {
      emit(result)
    }
  }

  let exitCode = 0
  const summary = renderCheckSummary(results)
  if (summary) {
    process.stderr.write(`${summary}\n`)
    exitCode = 1
  }

  if (before !== undefined) {
    const after = await snapshotDirtyTree()
    if (after === undefined) {
      throw new Error('Could not snapshot the working tree after the check.')
    }
    const mutated = treeMutationDelta(before, after)
    if (mutated.length) {
      process.stderr.write(
        '[check] a step changed the working tree during a read-only run\n' +
          '  Where: scripts/check.mts, between the before and after snapshots.\n' +
          '  Saw: tracked paths modified by a run without --fix; wanted no writes at all.\n' +
          '  Fix: gate the write behind --fix. Paths touched:\n' +
          mutated.map(filename => `    ${JSON.stringify(filename)}\n`).join(''),
      )
      exitCode = 1
    }
  }

  if (exitCode === 0) {
    process.stdout.write('[check] passed\n')
  }
  return exitCode
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs the aggregated check suite — scoped lint plus a full type check — and reports every failure in one pass',
  help: `Usage: pnpm run check [flags]

  --modified, --changed  lint files modified vs HEAD (the default)
  --staged               lint the files in the git index
  --all                  lint the entire workspace
  --fix                  run the steps in autofix mode, serially
  --quiet                suppress the lint step's progress output

  The type check has no scope: tsgo always reads the whole program.`,
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
