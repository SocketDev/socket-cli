import { promises as fs } from 'node:fs'
import path from 'node:path'

import { TERMINAL_SNAPSHOTS_DIR } from '../../paths/terminal-tests.mts'

const PATCH_VERSION_SCREENSHOT = `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-patch-version.svg`
const ROOT = path.resolve(import.meta.dirname, '../../..')

export interface SnapshotDependency {
  readonly packageName: string
  readonly source: string
  readonly versionPath: readonly string[]
  readonly snapshots: readonly string[]
  readonly versionSnapshots?: readonly string[]
  readonly testNamePattern: string
}

export const SNAPSHOT_DEPENDENCIES = {
  coana: {
    packageName: '@coana-tech/cli',
    source: 'package.json',
    versionPath: ['socket', 'build', 'dependencies', 'coana', 'version'],
    snapshots: [
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-help-ci.svg`,
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-help-fix.svg`,
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-help-scan-create.svg`,
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-help-scan-reach.svg`,
    ],
    testNamePattern:
      'captures native help for (ci|fix|scan create|scan reach)$',
  },
  patch: {
    packageName: '@socketsecurity/socket-patch',
    source: 'package.json',
    versionPath: ['dependencies', '@socketsecurity/socket-patch'],
    snapshots: [
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-patch-apply-help.svg`,
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-patch-rollback-help.svg`,
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-patch-get-help.svg`,
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-patch-scan-help.svg`,
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-patch-list-help.svg`,
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-patch-remove-help.svg`,
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-patch-setup-help.svg`,
      `${TERMINAL_SNAPSHOTS_DIR}/cli.native.socket-patch-repair-help.svg`,
      PATCH_VERSION_SCREENSHOT,
    ],
    versionSnapshots: [PATCH_VERSION_SCREENSHOT],
    testNamePattern:
      'captures bundled patch help for (apply|rollback|get|scan|list|remove|setup|repair)|captures bundled socket-patch version',
  },
} as const satisfies Record<string, SnapshotDependency>

export type SnapshotDependencyName = 'coana' | 'patch' | 'socket-patch'
type SnapshotDependencyMapName = keyof typeof SNAPSHOT_DEPENDENCIES

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function snapshotVersionPattern(version: string): string {
  return `(?<![\\w.+-])${escapeRegExp(version)}(?=$|[\\s<,;:)\\]]|\\.(?=$|\\s|<))`
}

export function snapshotContainsVersion(
  contents: string,
  version: string,
): boolean {
  return new RegExp(snapshotVersionPattern(version)).test(contents)
}

/**
 * Replace a pinned version in a terminal SVG snapshot without changing the
 * rendered row width. The row's trailing spaces absorb the length difference.
 */
export function swapVersionInSnapshot(
  contents: string,
  from: string,
  to: string,
): string {
  const pattern = new RegExp(`${snapshotVersionPattern(from)}(\\S*)( *)`, 'g')
  let found = false
  const swapped = contents.replace(
    pattern,
    (_match, tail: string, padding: string) => {
      found = true
      const width = from.length + padding.length
      if (to.length > width) {
        throw new Error(`No room in the row to replace ${from} with ${to}`)
      }
      return `${to}${tail}${' '.repeat(width - to.length)}`
    },
  )
  if (!found) {
    if (snapshotContainsVersion(contents, to)) {
      return contents
    }
    throw new Error(`The snapshot does not mention ${from}`)
  }
  return swapped
}

export interface StaleSnapshotDependency {
  readonly dependencyName: SnapshotDependencyName
  readonly packageName: string
  readonly version: string
  readonly snapshots: readonly string[]
}

export async function readPinnedVersion(
  dependency: SnapshotDependency,
): Promise<string> {
  const source = await fs.readFile(path.join(ROOT, dependency.source), 'utf8')
  let version: unknown = JSON.parse(source)
  const { versionPath } = dependency
  for (let i = 0; i < versionPath.length; i += 1) {
    const segment = versionPath[i]!
    if (
      !version ||
      typeof version !== 'object' ||
      !Object.hasOwn(version, segment)
    ) {
      version = undefined
      break
    }
    version = (version as Record<string, unknown>)[segment]
  }
  if (typeof version !== 'string' || !version) {
    throw new Error(
      `Could not read ${dependency.packageName} version from ${dependency.source}`,
    )
  }
  return version
}

export async function findStaleSnapshotDependencies(): Promise<
  StaleSnapshotDependency[]
> {
  const findings = await Promise.all(
    (
      Object.entries(SNAPSHOT_DEPENDENCIES) as Array<
        [string, SnapshotDependency]
      >
    ).map(async ([name, dependency]) => {
      const version = await readPinnedVersion(dependency)
      const versionSnapshots =
        dependency.versionSnapshots ?? dependency.snapshots
      const snapshots = await Promise.all(
        versionSnapshots.map(async snapshot => ({
          path: snapshot,
          contents: await fs.readFile(path.join(ROOT, snapshot), 'utf8'),
        })),
      )
      const staleSnapshots = snapshots
        .filter(
          snapshot => !snapshotContainsVersion(snapshot.contents, version),
        )
        .map(snapshot => snapshot.path)
      if (staleSnapshots.length) {
        return {
          dependencyName:
            name === 'patch'
              ? 'socket-patch'
              : (name as SnapshotDependencyName),
          packageName: dependency.packageName,
          version,
          snapshots: dependency.versionSnapshots
            ? dependency.snapshots
            : staleSnapshots,
        }
      }
      return undefined
    }),
  )
  const stale: StaleSnapshotDependency[] = []
  for (let i = 0; i < findings.length; i += 1) {
    const finding = findings[i]
    if (finding) {
      stale.push(finding)
    }
  }
  return stale
}

export function normalizeSnapshotDependencyName(
  name: string,
): SnapshotDependencyMapName | undefined {
  if (name === 'socket-patch') {
    return 'patch'
  }
  if (name === 'coana' || name === 'patch') {
    return name
  }
  return undefined
}

export function snapshotDependencyUpdateHint(
  stale: readonly StaleSnapshotDependency[],
): string {
  return stale
    .map(
      dependency =>
        `These screens do not match ${dependency.packageName}@${dependency.version}.\n` +
        dependency.snapshots.map(snapshot => `  - ${snapshot}`).join('\n') +
        `\nRun pnpm snapshots:refresh:dep ${dependency.dependencyName}`,
    )
    .join('\n\n')
}

export async function assertSnapshotDependenciesCurrent(): Promise<void> {
  const stale = await findStaleSnapshotDependencies()
  if (stale.length) {
    throw new Error(snapshotDependencyUpdateHint(stale))
  }
}
