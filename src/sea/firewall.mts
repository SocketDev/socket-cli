import { constants as osConstants } from 'node:os'

import {
  additionalFirewallTools,
  firewallInstallHelp,
  isMissingFirewall,
  unsupportedWrappers,
} from './firewall-tools.mts'
import { commonFlags } from '../flags.mts'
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
  '--no-banner',
  '--no-spinner',
  '--help',
  '-h',
  '--dry-run',
])

// Only a leading Socket option belongs to the wrapper. Keep the package
// manager's options and everything after the first operand verbatim.
export function splitFirewallArgs(argv: readonly string[]) {
  let i = 0
  while (i < argv.length && wrapperFlags.has(argv[i]!)) {
    i += 1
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
    ${firewallInstallHelp}${name === 'go' ? ' ' + goRequirement : ''}`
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

      const startedAt = await trackSubprocessStart(name)
      const child = spawn('sfw', [name, ...forwarded], { stdio: 'inherit' })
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
          error instanceof Error &&
          'code' in error &&
          error.code === 'ABORT_ERR'
            ? error.cause
            : undefined
        if (
          reason === 'SIGHUP' ||
          reason === 'SIGINT' ||
          reason === 'SIGTERM'
        ) {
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
      process.exitCode = exitCode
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
