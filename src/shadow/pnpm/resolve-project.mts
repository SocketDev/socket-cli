import path from 'node:path'

import constants, {
  PACKAGE_JSON,
  PNPM_LOCK_YAML,
  PNPM_WORKSPACE_YAML,
} from '../../constants.mts'
import { findUp } from '../../utils/fs.mts'
import { isRecord } from '../../utils/objects.mts'
import { isPathInsideDir } from '../../utils/socket-json-paths.mts'
import { spawn } from '../../utils/spawn.mts'

export type PnpmResolveProject = {
  lockfiles: string[]
  root: string
  snapshotPaths: Set<string>
}

type PnpmOption = { name: string; args: string[] }

// Options that accept the next argument in both update and install.
const VALUE_OPTIONS = new Set([
  '--allow-build',
  '--cache-dir',
  '--changed-files-ignore-pattern',
  '--cpu',
  '--depth',
  '--dir',
  '--env-file',
  '--fetch-retries',
  '--fetch-timeout',
  '--filter',
  '--filter-prod',
  '--global-dir',
  '--http-proxy',
  '--https-proxy',
  '--libc',
  '--lockfile-dir',
  '--loglevel',
  '--network-concurrency',
  '--no-proxy',
  '--node-linker',
  '--npmrc-auth-file',
  '--os',
  '--pnpmfile',
  '--prefix',
  '--registry',
  '--reporter',
  '--save-catalog-name',
  '--save-prefix',
  '--state-dir',
  '--store-dir',
  '--tag',
  '--test-pattern',
  '--use-node-version',
  '--user-agent',
  '--workspace-concurrency',
  '--workspace-packages',
  '-C',
  '-F',
])

const RESOLUTION_OPTIONS = new Set([
  '--changeset',
  '--config',
  '--config.frozen-lockfile',
  '--config.ignore-manifest-check',
  '--depth',
  '--fix-lockfile',
  '--frozen-lockfile',
  '--global',
  '--ignore-manifest-check',
  '--ignore-workspace-root-check',
  '--include-github-actions',
  '--interactive',
  '--latest',
  '--long',
  '--no-changeset',
  '--no-frozen-lockfile',
  '--no-interactive',
  '--no-latest',
  '--no-save',
  '--no-save-peer',
  '--no-save-types',
  '--patches',
  '--peer',
  '--save-build',
  '--save-catalog',
  '--save-catalog-name',
  '--save-dev',
  '--save-exact',
  '--save-optional',
  '--save-peer',
  '--save-prefix',
  '--save-prod',
  '--save-types',
  '--save-workspace-protocol',
  '--tag',
  '--tilde',
  '--update-checksums',
  '--workspace',
  '-E',
  '-L',
  '-T',
  '-g',
  '-i',
])

const LAYOUT_OPTIONS = new Set([
  '--env-file',
  '--ignore-workspace',
  '--lockfile',
  '--lockfile-dir',
  '--no-ignore-workspace',
  '--no-lockfile',
  '--no-shared-workspace-lockfile',
  '--npmrc-auth-file',
  '--shared-workspace-lockfile',
  '--workspace-packages',
])

export function getPnpmOptions(args: readonly string[]): PnpmOption[] {
  const options: PnpmOption[] = []
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]!
    if (!arg.startsWith('-')) {
      continue
    }
    const eq = arg.indexOf('=')
    const name = eq === -1 ? arg : arg.slice(0, eq)
    const value = args[i + 1]
    if (
      eq === -1 &&
      (VALUE_OPTIONS.has(name) || name.startsWith('--config.')) &&
      value !== undefined &&
      !value.startsWith('-')
    ) {
      options.push({ name, args: [arg, value] })
      i += 1
    } else {
      options.push({ name, args: [arg] })
    }
  }
  return options
}

export function getPnpmFrozenInstallArgs(
  command: string,
  options: PnpmOption[],
  terminatorArgs: readonly string[],
): string[] {
  const runTests = command === 'install-test' || command === 'it'
  // For add, these aliases save the new dependency in a particular section.
  // For install, -D and -P would instead remove dependencies from other sections.
  const addOnly = new Set(['-D', '-O', '-P'])
  const installOptions = options.filter(
    ({ name }) =>
      !RESOLUTION_OPTIONS.has(name) &&
      (command !== 'add' || !addOnly.has(name)),
  )
  return [
    runTests ? 'install-test' : 'install',
    ...installOptions.flatMap(option => option.args),
    '--frozen-lockfile',
    ...(runTests ? terminatorArgs : []),
  ]
}

export async function getPnpmResolveProject({
  cwd,
  env,
  options,
  realPnpmPath,
}: {
  cwd: string
  env: NodeJS.ProcessEnv
  options: PnpmOption[]
  realPnpmPath: string
}): Promise<PnpmResolveProject> {
  // pnpm prefers --dir over its legacy --prefix option.
  const dir =
    options.findLast(({ name }) => name === '-C' || name === '--dir') ??
    options.findLast(({ name }) => name === '--prefix')
  const dirArg = dir?.args[0]
  const eq = dirArg?.indexOf('=') ?? -1
  const projectDir = path.resolve(
    cwd,
    dir?.args[1] ?? (eq < 0 ? '.' : dirArg!.slice(eq + 1)),
  )
  const workspaceOption = options.findLast(
    ({ name }) =>
      name === '--ignore-workspace' || name === '--no-ignore-workspace',
  )?.args[0]
  const ignoreWorkspace =
    workspaceOption === '--ignore-workspace' ||
    workspaceOption === '--ignore-workspace=true'
  const workspaceYaml = ignoreWorkspace
    ? undefined
    : await findUp(PNPM_WORKSPACE_YAML, { cwd: projectDir })
  const root = workspaceYaml ? path.dirname(workspaceYaml) : projectDir
  const layoutArgs = options
    .filter(
      ({ name }) => LAYOUT_OPTIONS.has(name) || name.startsWith('--config.'),
    )
    .flatMap(option => option.args)

  const { stdout: configOutput } = await spawn(
    realPnpmPath,
    ['config', 'list', '--json', ...layoutArgs],
    { cwd: projectDir, env, shell: constants.WIN32, stdio: 'pipe' },
  )
  const config: unknown = JSON.parse(configOutput)
  if (!isRecord(config)) {
    throw new Error('pnpm did not report its lockfile settings.')
  }
  if (
    config['lockfile'] === false ||
    config['lockfile'] === 'false' ||
    config['useLockfile'] === false ||
    config['useLockfile'] === 'false' ||
    config['gitBranchLockfile'] === true ||
    config['gitBranchLockfile'] === 'true' ||
    config['git-branch-lockfile'] === true ||
    config['git-branch-lockfile'] === 'true'
  ) {
    throw new Error('These pnpm lockfile settings cannot be checked.')
  }

  const projects = new Set([root, projectDir])
  if (workspaceYaml) {
    const { stdout: projectOutput } = await spawn(
      realPnpmPath,
      ['list', '--recursive', '--depth', '-1', '--json', ...layoutArgs],
      { cwd: projectDir, env, shell: constants.WIN32, stdio: 'pipe' },
    )
    const workspaceProjects: unknown = JSON.parse(projectOutput)
    if (!Array.isArray(workspaceProjects)) {
      throw new Error('pnpm did not report its workspace projects.')
    }
    for (const project of workspaceProjects) {
      if (
        !isRecord(project) ||
        typeof project['path'] !== 'string' ||
        !path.isAbsolute(project['path'])
      ) {
        throw new Error('pnpm reported a project without an absolute path.')
      }
      if (!isPathInsideDir(root, project['path'])) {
        throw new Error('A pnpm workspace project is outside the workspace.')
      }
      projects.add(project['path'])
    }
  }

  const shared =
    config['sharedWorkspaceLockfile'] ?? config['shared-workspace-lockfile']
  const lockfileDir = config['lockfileDir'] ?? config['lockfile-dir']
  const lockfileRoots =
    shared === false || shared === 'false' ? projects : [root]
  const lockfiles = [
    ...new Set(
      Array.from(lockfileRoots, dir =>
        path.resolve(
          dir,
          typeof lockfileDir === 'string' ? lockfileDir : '.',
          PNPM_LOCK_YAML,
        ),
      ),
    ),
  ]
  return {
    lockfiles,
    root,
    snapshotPaths: new Set([
      ...lockfiles,
      ...(workspaceYaml
        ? [workspaceYaml]
        : [path.join(root, PNPM_WORKSPACE_YAML)]),
      ...Array.from(projects, dir => path.join(dir, PACKAGE_JSON)),
    ]),
  }
}
