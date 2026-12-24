import { constants as osConstants } from 'node:os'

import which from 'which'

import { commonFlags } from '../flags.mts'
import {
  additionalFirewallTools,
  firewallInstallHelp,
  firewallToken,
  isMissingFirewall,
  unsupportedWrappers,
} from './firewall-tools.mts'
import { cleanupBundledTool, getBundledTool, isSea } from './runtime.mts'
import { validateApiToken } from '../utils/api-token.mts'
import { InputError } from '../utils/errors.mts'
import { logger } from '../utils/logger.mts'
import { meowOrExit } from '../utils/meow-with-subcommands.mts'
import { isSpawnError, spawn } from '../utils/spawn.mts'
import {
  trackSubprocessExit,
  trackSubprocessStart,
} from '../utils/telemetry/integration.mts'

import type { CliSubcommand } from '../utils/meow-with-subcommands.mts'

const wrapperFlags = new Set([
  '--no-interactive',
  '-n',
  '--no-header',
  '--no-spinner',
  '--help',
  '-h',
  '--dry-run',
])

// Only a leading Socket option belongs to the wrapper. Keep the package
// manager's options and everything after the first operand verbatim.
export function splitFirewallArgs(argv: readonly string[]) {
  let i = 0
  while (i < argv.length) {
    const arg = argv[i]!
    if (arg === '--header' && argv[i + 1] && !argv[i + 1]!.startsWith('-')) {
      i += 2
    } else if (
      arg === '--header' ||
      arg.startsWith('--header=') ||
      wrapperFlags.has(arg)
    ) {
      i += 1
    } else {
      break
    }
  }
  return {
    socket: argv.slice(0, i),
    forwarded: argv.slice(argv[i] === '--' ? i + 1 : i),
  }
}

const platformLabels: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'macOS',
  linux: 'Linux',
  win32: 'Windows',
}
const goRequirement = 'Go Wrapper Mode requires Linux.'

export function firewallWrapperError(name: string, platform: NodeJS.Platform) {
  const reason =
    unsupportedWrappers.get(name) ??
    (name === 'go' && platform !== 'linux' ? goRequirement : undefined)
  if (reason) {
    const label = platformLabels[platform] ?? platform
    return `Socket Firewall cannot wrap ${name} on ${label}. ${reason}`
  }
  return undefined
}

async function runFirewall(
  executable: string,
  name: string,
  forwarded: readonly string[],
) {
  const startedAt = await trackSubprocessStart(name)
  const child = spawn(executable, [name, ...forwarded], { stdio: 'inherit' })
  let signal = child.process.signalCode
  let exitCode = 1
  try {
    await child
  } catch (error) {
    if (isMissingFirewall(error)) {
      throw new InputError(firewallInstallHelp)
    }
    // The shared spawn helper aborts its children when Socket is signaled.
    const reason =
      error instanceof Error && 'code' in error && error.code === 'ABORT_ERR'
        ? error.cause
        : undefined
    if (reason === 'SIGHUP' || reason === 'SIGINT' || reason === 'SIGTERM') {
      signal = reason
    } else if (!isSpawnError(error) && !child.process.signalCode) {
      throw error
    }
  } finally {
    signal ??= child.process.signalCode
    // Socket has its own signal handlers. Use the shell's exit status for
    // a signal whether the parent or the package manager was interrupted.
    exitCode = signal
      ? 128 + osConstants.signals[signal]
      : (child.process.exitCode ?? 1)
    await trackSubprocessExit(name, startedAt, exitCode)
  }
  return exitCode
}

export function firewallCommand(
  name: string,
  description: string,
  hidden = false,
): CliSubcommand {
  const unsupported = unsupportedWrappers.get(name)
  const usage = unsupported
    ? `Socket Firewall cannot wrap ${name}. ${unsupported}`
    : `Runs sfw ${name} with your package manager arguments.
    To pass a leading Socket flag to ${name}, use socket ${name} -- <flag>.
    ${isSea() ? 'Socket uses sfw on PATH first, then the built-in copy.' : firewallInstallHelp}${name === 'go' ? ' ' + goRequirement : ''}`
  return {
    description,
    hidden,
    group: 'firewall',
    socketArgs: argv => splitFirewallArgs(argv).socket,
    async run(argv, importMeta, { parentName }) {
      const { forwarded, socket } = splitFirewallArgs(argv)
      const cli = meowOrExit({
        argv: socket,
        importMeta,
        parentName,
        config: {
          commandName: name,
          description,
          hidden,
          flags: commonFlags,
          help: command => `Usage
      $ ${command} [options] ...

    ${usage}`,
        },
      })
      const errorMessage = firewallWrapperError(name, process.platform)
      if (errorMessage) {
        throw new InputError(errorMessage)
      }
      if (cli.flags['dryRun']) {
        logger.log(`[DryRun] sfw ${[name, ...forwarded].join(' ')}`)
        return
      }

      // Keep an installed edition. A clean machine uses the verified SEA copy.
      const token = validateApiToken(firewallToken(process.env))
      const bundled =
        isSea() && !which.sync('sfw', { nothrow: true })
          ? await getBundledTool(token ? 'sfw' : 'sfw-free')
          : undefined
      try {
        process.exitCode = await runFirewall(bundled ?? 'sfw', name, forwarded)
      } finally {
        if (bundled) {
          await cleanupBundledTool(bundled)
        }
      }
    },
  }
}

// These tools are available only in the native RC. SFW handles edition and
// registry policy for supported wrappers.
export function additionalFirewallCommands(): Record<string, CliSubcommand> {
  return Object.fromEntries(
    additionalFirewallTools.map(name => [
      name,
      firewallCommand(
        name,
        unsupportedWrappers.has(name)
          ? `Wrapper Mode is unavailable for ${name}`
          : `Run ${name} through Socket Firewall`,
        unsupportedWrappers.has(name),
      ),
    ]),
  )
}
