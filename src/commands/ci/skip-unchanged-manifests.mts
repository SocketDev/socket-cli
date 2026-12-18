import path from 'node:path'

import micromatch from 'micromatch'

import { isFullCommitHash } from '../../utils/git.mts'
import {
  filterBySupportedScanFiles,
  getSupportedFilePatterns,
} from '../../utils/glob.mts'
import { spawn } from '../../utils/spawn.mts'

import type { SocketSdkSuccessResult } from '@socketsecurity/sdk'

export type CiManifestChangeCheck =
  | { decision: 'scan'; reason: string }
  | { decision: 'skip'; changedFiles: string[] }

/**
 * Returns a skip decision only when Git can prove a clean PR range contains
 * no changes to files supported by Socket's org-scoped manifest patterns.
 * Git or classification uncertainty always falls back to a regular scan.
 */
export async function checkCiManifestChanges({
  additionalIgnores = [],
  baseCommitHash,
  cwd,
  supportedFiles,
}: {
  additionalIgnores?: string[]
  baseCommitHash: string | undefined
  cwd: string
  supportedFiles: SocketSdkSuccessResult<'getSupportedFiles'>['data']
}): Promise<CiManifestChangeCheck> {
  if (!baseCommitHash) {
    return { decision: 'scan', reason: 'missing-base-commit' }
  }
  if (!isFullCommitHash(baseCommitHash)) {
    return { decision: 'scan', reason: 'invalid-base-commit' }
  }
  try {
    const patterns = getSupportedFilePatterns(supportedFiles)
    if (
      !patterns.length ||
      patterns.some(pattern => pattern === '**/undefined' || pattern === '**/')
    ) {
      return { decision: 'scan', reason: 'no-supported-file-patterns' }
    }

    const status = await spawn(
      'git',
      ['status', '--porcelain', '--untracked-files=all'],
      { cwd },
    )
    if (status.stdout.trim()) {
      return { decision: 'scan', reason: 'working-tree-not-clean' }
    }

    // NUL delimiters preserve spaces and unusual characters in paths. The
    // three-dot range mirrors PR comparison semantics and fails closed when
    // the base commit is absent from a shallow checkout. Raw records expose
    // file modes too, so links and submodules can be treated conservatively.
    const diff = await spawn(
      'git',
      [
        'diff',
        '--raw',
        '--no-relative',
        '--no-renames',
        '-z',
        `${baseCommitHash}...HEAD`,
      ],
      { cwd, stripAnsi: false },
    )
    const rawEntries = diff.stdout.split('\0')
    const changedFiles: string[] = []
    for (let i = 0; i + 1 < rawEntries.length; i += 2) {
      const header = rawEntries[i] ?? ''
      if (/^:(?:120000|160000) |^:\d{6} (?:120000|160000) /u.test(header)) {
        return { decision: 'scan', reason: 'link-or-submodule-changed' }
      }
      const file = rawEntries[i + 1]
      if (file) {
        changedFiles.push(file)
      }
    }

    // Configuration changes can alter discovery even when they are not
    // dependency manifests themselves, so they must keep the normal scan.
    if (
      changedFiles.some(file =>
        /(^|\/)(?:socket\.json|socket\.ya?ml|\.gitignore|\.gitmodules|pyvenv\.cfg)$/iu.test(
          file,
        ),
      )
    ) {
      return { decision: 'scan', reason: 'scan-configuration-changed' }
    }
    if (!changedFiles.length) {
      return { decision: 'scan', reason: 'empty-change-set' }
    }

    const changedManifests = filterBySupportedScanFiles(
      changedFiles,
      supportedFiles,
    )
    let prefix = ''
    if (additionalIgnores.length && changedManifests.length) {
      const { stdout } = await spawn('git', ['rev-parse', '--show-prefix'], {
        cwd,
        stdioString: false,
      })
      prefix = stdout.toString().replace(/\r?\n$/u, '')
    }
    const needsScan = changedManifests.some(
      file =>
        !additionalIgnores.length ||
        !file.startsWith(prefix) ||
        !micromatch.some(file.slice(prefix.length), additionalIgnores, {
          dot: true,
        }),
    )
    return needsScan
      ? { decision: 'scan', reason: 'supported-manifest-changed' }
      : { decision: 'skip', changedFiles }
  } catch {
    return { decision: 'scan', reason: 'git-range-unavailable' }
  }
}

/** Git's diff can only prove that tracked, regular manifest inputs are unchanged. */
export async function hasTrackedManifestInputs(
  cwd: string,
  discovered: readonly string[],
): Promise<boolean> {
  if (!discovered.length) {
    return false
  }
  const { stdout } = await spawn('git', ['ls-files', '--stage', '-z'], {
    cwd,
    stripAnsi: false,
  })
  const tracked = new Set<string>()
  for (const entry of stdout.split('\0')) {
    if (!entry) {
      continue
    }
    // A symlinked manifest or directory can change when only its target changes.
    // A submodule's files similarly belong to a different index.
    if (!entry.startsWith('100644 ') && !entry.startsWith('100755 ')) {
      return false
    }
    tracked.add(entry.slice(entry.indexOf('\t') + 1))
  }
  return discovered.every(file =>
    tracked.has(
      path.relative(cwd, path.resolve(cwd, file)).split(path.sep).join('/'),
    ),
  )
}
