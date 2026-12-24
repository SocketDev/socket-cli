import { FLAG_DRY_RUN, FLAG_HELP } from '../constants.mts'

import type { DlxFlags } from './common.mts'

export type ParsedPmArgv = {
  // The subcommand the package manager will run, after global options and
  // prefix commands such as `yarn global`.
  command: string | undefined
  commandIndex: number | undefined
  prefixIndex: number | undefined
  // The value of the last directory option, such as `pnpm -C` or
  // `yarn --cwd`.
  dir: string | undefined
  lockfileDir?: string | undefined
  workspace?: string | undefined
  // Whether `--dry-run` applies to the package manager itself.
  dryRun: boolean
  // `[command, ...args]` without global options, their values, or `--`.
  // Specs after `--` are kept. For dlx, it ends at the target package.
  scanArgs: string[]
}

type PmArgvSpec = {
  defaultCommand?: string | undefined
  dirFlags: ReadonlySet<string>
  dlxCommands: ReadonlySet<string>
  dlxFlags: DlxFlags
  dryRunApplies: boolean
  infoFlags: ReadonlySet<string>
  // Prefix commands, e.g. `yarn workspace <name> add`.
  prefixCommands: ReadonlyMap<string, PrefixCommand>
  // Global options that take the next argument as their value.
  valueFlags: ReadonlySet<string>
}

type PrefixCommand = {
  // Positionals that follow the prefix before the real command.
  positionals: number
  // Options of the prefix that take a value.
  valueFlags?: ReadonlySet<string> | undefined
}

type ParsedOption = {
  consumed: number
  name: string
  value: string | undefined
}

// pnpm's dlx options. pnpm stops parsing options at the first positional
// after `dlx`.
export const DLX_FLAGS_PNPM: DlxFlags = {
  package: new Set(['--package']),
  withValue: new Set([
    '--allow-build',
    '--changed-files-ignore-pattern',
    '--cpu',
    '--dir',
    '--filter',
    '--filter-prod',
    '--libc',
    '--loglevel',
    '--os',
    '--prefix',
    '--reporter',
    '--test-pattern',
    '--use-node-version',
    '--workspace-concurrency',
    '--workspace-packages',
    '-C',
    '-F',
  ]),
}

export const DLX_FLAGS_YARN: DlxFlags = {
  package: new Set(['--package', '-p']),
  withValue: new Set(),
}

// pnpm uses both command options and typed settings to find the command.
// An option with unknown arity must not eat the next positional.
export const PNPM_VALUE_FLAGS: ReadonlySet<string> = new Set([
  ...DLX_FLAGS_PNPM.package,
  ...DLX_FLAGS_PNPM.withValue,
  '--cache-dir',
  '--env-file',
  '--global-dir',
  '--http-proxy',
  '--https-proxy',
  '--lockfile-dir',
  '--lockfile-directory',
  '--modules-dir',
  '--no-proxy',
  '--noproxy',
  '--npmrc-auth-file',
  '--proxy',
  '--registry',
  '--state-dir',
  '--store',
  '--store-dir',
  '--userconfig',
  '--virtual-store-dir',
])

const PNPM_ARGV_SPEC: PmArgvSpec = {
  dirFlags: new Set(['--dir', '--prefix', '-C']),
  dlxCommands: new Set(['dlx']),
  dlxFlags: DLX_FLAGS_PNPM,
  dryRunApplies: true,
  infoFlags: new Set([FLAG_HELP, '-h']),
  prefixCommands: new Map([
    ['m', { positionals: 0 }],
    ['multi', { positionals: 0 }],
    ['recursive', { positionals: 0 }],
  ]),
  valueFlags: PNPM_VALUE_FLAGS,
}

// Yarn Classic binds a value to these options even when it looks like a
// command, so a wrong entry here would pick the wrong command.
const YARN_ARGV_SPEC: PmArgvSpec = {
  defaultCommand: 'install',
  dirFlags: new Set(['--cwd']),
  dlxCommands: new Set(['dlx']),
  dlxFlags: DLX_FLAGS_YARN,
  // Yarn has no `--dry-run` for installs or dlx.
  dryRunApplies: false,
  infoFlags: new Set([FLAG_HELP, '--version', '-h', '-v']),
  prefixCommands: new Map<string, PrefixCommand>([
    ['global', { positionals: 0 }],
    ['workspace', { positionals: 1 }],
    // `yarn workspaces foreach [options] <command>`.
    [
      'workspaces',
      {
        positionals: 1,
        valueFlags: new Set([
          '--exclude',
          '--from',
          '--include',
          '--jobs',
          '-j',
        ]),
      },
    ],
  ]),
  valueFlags: new Set([
    '--cache-folder',
    '--cwd',
    '--emoji',
    '--global-folder',
    '--https-proxy',
    '--link-folder',
    '--modules-folder',
    '--mutex',
    '--network-concurrency',
    '--network-timeout',
    '--otp',
    '--preferred-cache-folder',
    '--prod',
    '--production',
    '--proxy',
    '--registry',
    '--scripts-prepend-node-path',
    '--use-yarnrc',
  ]),
}

function isOption(arg: string): boolean {
  return arg.length > 1 && arg.startsWith('-') && arg !== '--'
}

function readOption(
  args: readonly string[],
  index: number,
  valueFlags: ReadonlySet<string>,
): ParsedOption {
  const arg = args[index]!
  const eqIndex = arg.indexOf('=')
  if (eqIndex !== -1) {
    return {
      consumed: 1,
      name: arg.slice(0, eqIndex),
      value: arg.slice(eqIndex + 1),
    }
  }
  // Combined short options like `-rF` take a value for their last letter.
  const name = !arg.startsWith('--') && arg.length > 2 ? `-${arg.at(-1)}` : arg
  const next = args[index + 1]
  if (valueFlags.has(name) && next !== undefined && next !== '--') {
    return { consumed: 2, name, value: next }
  }
  return { consumed: 1, name, value: undefined }
}

function parsePmArgv(args: readonly string[], spec: PmArgvSpec): ParsedPmArgv {
  const { length } = args
  let command: string | undefined
  let dir: string | undefined
  let dryRun = false
  let lockfileDir: string | undefined
  let workspace: string | undefined
  let expectWorkspace = false
  let prefixIndex: number | undefined
  let skipPositionals = 0
  let valueFlags = spec.valueFlags
  let i = 0
  let afterTerminator = false
  const leadingDlxOptions: string[] = []

  const noteOption = (option: ParsedOption): boolean => {
    const isDir = spec.dirFlags.has(option.name)
    if (isDir) {
      dir = option.value
    }
    if (
      option.name === '--lockfile-dir' ||
      option.name === '--lockfile-directory'
    ) {
      lockfileDir = option.value
    }
    if (option.name === FLAG_DRY_RUN && spec.dryRunApplies) {
      dryRun = option.value === undefined || option.value === 'true'
    }
    return isDir || valueFlags.has(option.name) || option.name === FLAG_DRY_RUN
  }

  const noScan = (): ParsedPmArgv => ({
    command: undefined,
    commandIndex: undefined,
    prefixIndex,
    dir,
    dryRun,
    scanArgs: [],
  })

  while (i < length) {
    const arg = args[i]!
    if (!afterTerminator && arg === '--') {
      // Some package-manager versions accept a command after the separator.
      // Tokens from here on are positional and cannot set global options.
      afterTerminator = true
      i += 1
      continue
    }
    if (!afterTerminator && isOption(arg)) {
      const option = readOption(args, i, valueFlags)
      if (spec.infoFlags.has(arg)) {
        return noScan()
      }
      noteOption(option)
      if (
        spec.dlxFlags.package.has(option.name) &&
        valueFlags.has(option.name) &&
        option.value !== undefined
      ) {
        leadingDlxOptions.push(...args.slice(i, i + option.consumed))
      }
      i += option.consumed
      continue
    }
    i += 1
    if (skipPositionals) {
      if (expectWorkspace) {
        workspace = arg
        expectWorkspace = false
      }
      skipPositionals -= 1
      continue
    }
    const prefix = spec.prefixCommands.get(arg)
    if (prefix) {
      prefixIndex = i - 1
      expectWorkspace = arg === 'workspace'
      skipPositionals = prefix.positionals
      if (prefix.valueFlags) {
        valueFlags = new Set([...valueFlags, ...prefix.valueFlags])
      }
      continue
    }
    command = arg
    break
  }

  if (command === undefined) {
    // Yarn defaults to install when no command was supplied.
    command = prefixIndex !== undefined ? undefined : spec.defaultCommand
    return {
      command,
      commandIndex: undefined,
      prefixIndex,
      dir,
      dryRun,
      scanArgs: command === undefined ? [] : [command],
    }
  }

  const commandIndex = i - 1
  const scanArgs = [command]

  if (spec.dlxCommands.has(command)) {
    // pnpm also accepts package options before the dlx command.
    scanArgs.push(...leadingDlxOptions)
    if (afterTerminator) {
      const target = args[i]
      if (target !== undefined && !isOption(target) && target !== '--') {
        scanArgs.push(target)
      }
      return {
        command,
        commandIndex,
        prefixIndex,
        dir,
        dryRun,
        lockfileDir,
        scanArgs,
        workspace,
      }
    }
    const { dlxFlags } = spec
    const dlxValueFlags = new Set([
      ...dlxFlags.package,
      ...dlxFlags.withValue,
      ...valueFlags,
    ])
    while (i < length) {
      const arg = args[i]!
      if (arg === '--') {
        const target = args[i + 1]
        if (target !== undefined) {
          scanArgs.push(target)
        }
        break
      }
      if (isOption(arg)) {
        const option = readOption(args, i, dlxValueFlags)
        if (arg === FLAG_HELP || arg === '-h') {
          return noScan()
        }
        const isGlobal = noteOption(option)
        if (!isGlobal || dlxFlags.package.has(option.name)) {
          scanArgs.push(...args.slice(i, i + option.consumed))
        }
        i += option.consumed
        continue
      }
      // The first positional is the target. Later arguments, including a
      // `--dry-run`, belong to the launched binary.
      scanArgs.push(arg)
      break
    }
    return {
      command,
      commandIndex,
      prefixIndex,
      dir,
      dryRun,
      lockfileDir,
      scanArgs,
      workspace,
    }
  }

  while (i < length) {
    const arg = args[i]!
    if (arg === '--') {
      afterTerminator = true
      i += 1
      continue
    }
    if (afterTerminator) {
      if (!isOption(arg)) {
        scanArgs.push(arg)
      }
      i += 1
      continue
    }
    if (isOption(arg)) {
      const option = readOption(args, i, valueFlags)
      if (arg === FLAG_HELP || arg === '-h') {
        return noScan()
      }
      const isGlobal = noteOption(option)
      if (!isGlobal) {
        scanArgs.push(...args.slice(i, i + option.consumed))
      }
      i += option.consumed
      continue
    }
    scanArgs.push(arg)
    i += 1
  }
  return {
    command,
    commandIndex,
    prefixIndex,
    dir,
    dryRun,
    lockfileDir,
    scanArgs,
    workspace,
  }
}

/**
 * Find the pnpm subcommand and the arguments to scan, skipping global
 * options such as `--filter`, `-C`, and `-w` that may come first.
 */
export function parsePnpmArgv(args: readonly string[]): ParsedPmArgv {
  return parsePmArgv(args, PNPM_ARGV_SPEC)
}

/**
 * Find the yarn subcommand and the arguments to scan, skipping global
 * options such as `--cwd` and prefixes such as `global`. Bare `yarn` runs
 * `install`.
 */
export function parseYarnArgv(args: readonly string[]): ParsedPmArgv {
  return parsePmArgv(args, YARN_ARGV_SPEC)
}

export function getPnpmResolveInvocation(
  args: readonly string[],
  commandIndex: number,
  prefixIndex: number | undefined,
): { args: string[]; terminatorArgs: string[] } {
  const leading = args.slice(0, commandIndex)
  const trailing = args.slice(commandIndex + 1)
  const globalOptions = leading.flatMap((arg, index) => {
    if (index === prefixIndex) {
      return ['--recursive']
    }
    return arg === '--' ? [] : [arg]
  })
  const separator = trailing.indexOf('--')
  if (leading.includes('--')) {
    return {
      args: [args[commandIndex]!, ...globalOptions],
      terminatorArgs: trailing.length ? ['--', ...trailing] : [],
    }
  }
  return {
    args: [
      args[commandIndex]!,
      ...globalOptions,
      ...(separator === -1 ? trailing : trailing.slice(0, separator)),
    ],
    terminatorArgs: separator === -1 ? [] : trailing.slice(separator),
  }
}
