import path from 'node:path'

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import which from 'which'

import {
  firewallWrapperError,
  splitFirewallArgs,
} from '../../../../src/sea/firewall.mts'
import {
  cleanupBundledTool,
  getBundledTool,
  isSea,
} from '../../../../src/sea/runtime.mts'
import { InputError } from '../../../../src/utils/errors.mts'
import { logger } from '../../../../src/utils/logger.mts'
import { socketCommandArgs } from '../../../../src/utils/meow-with-subcommands.mts'

import type { CliSubcommand } from '../../../../src/utils/meow-with-subcommands.mts'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock(import('../../../../src/utils/spawn.mts'), async importOriginal => ({
  ...(await importOriginal()),
  spawn,
}))
vi.mock(
  import('../../../../src/utils/telemetry/integration.mts'),
  async importOriginal => ({
    ...(await importOriginal()),
    trackSubprocessStart: async () => 0,
    trackSubprocessExit: async () => {},
  }),
)

vi.mock(import('../../../../src/sea/runtime.mts'), async original => ({
  ...(await original()),
  cleanupBundledTool: vi.fn(),
  getBundledTool: vi.fn(),
  isSea: vi.fn(() => false),
}))

const shared = ['npm', 'npx', 'pnpm', 'yarn']
const nativeOnly = ['pip', 'uv', 'cargo', 'gem', 'bundle', 'bundler', 'nuget']
const unsupported = {
  mvn: 'Maven requires a proxy setting in its config file.',
  gradle: 'Gradle requires a proxy setting in its config file.',
  poetry: 'For Python installs, use socket pip or socket uv.',
}
const context = { parentName: 'socket' }
const forwarded = ['run', 'a b', '--', '--dry-run', '--help']
let commands: Record<string, CliSubcommand>

beforeAll(async () => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  try {
    const { commandsForBuild } = await import('../../../../src/commands.mts')
    commands = commandsForBuild()
  } finally {
    vi.unstubAllEnvs()
  }
})

beforeEach(() => {
  const previousExitCode = process.exitCode
  onTestFinished(() => {
    process.exitCode = previousExitCode
  })
})

afterEach(() => {
  spawn.mockReset()
  vi.restoreAllMocks()
})

function mockChild(
  exitCode: number | null,
  error?: Error,
  signalCode?: NodeJS.Signals,
) {
  spawn.mockImplementationOnce(() =>
    Object.assign(error ? Promise.reject(error) : Promise.resolve(), {
      process: { exitCode, signalCode },
    }),
  )
}

function run(name: string, args: string[]) {
  return commands[name]!.run(['--no-header', ...args], import.meta, context)
}

describe.each([
  ['darwin', 'macOS'],
  ['linux', 'Linux'],
  ['win32', 'Windows'],
] as const)('Wrapper Mode on %s', (platform, label) => {
  beforeEach(() => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', {
      ...descriptor,
      value: platform,
    })
    onTestFinished(() => Object.defineProperty(process, 'platform', descriptor))
  })

  const supported = [...shared, ...nativeOnly]
  const blocked: Record<string, string> = { ...unsupported }
  if (platform === 'linux') {
    supported.push('go')
  } else {
    blocked['go'] = 'Go Wrapper Mode requires Linux.'
  }

  it.each(supported)(
    'runs %s through sfw with the original arguments',
    async name => {
      mockChild(0)
      await run(name, forwarded)
      expect(spawn).toHaveBeenCalledExactlyOnceWith(
        'sfw',
        [name, ...forwarded],
        { stdio: 'inherit' },
      )
      expect(process.exitCode).toBe(0)
    },
  )

  it.each(Object.entries(blocked))(
    'explains why %s cannot run, including in a dry run',
    async (name, reason) => {
      const error = new InputError(
        `Socket Firewall cannot wrap ${name} on ${label}. ${reason}`,
      )
      await expect(run(name, ['install'])).rejects.toThrow(error)
      await expect(run(name, ['--dry-run', 'install'])).rejects.toThrow(error)
      expect(spawn).not.toHaveBeenCalled()
    },
  )
})

it('keeps Socket flags separate from package manager flags', () => {
  const socket = ['--no-spinner', '--no-header']
  for (const args of [
    ['-n'],
    ['--no-interactive'],
    ['--header=full'],
    ['--header', 'compact'],
  ]) {
    const forwarded = ['install', '-n', '--header=none']
    expect(splitFirewallArgs([...args, ...forwarded])).toEqual({
      socket: args,
      forwarded,
    })
  }
  expect(splitFirewallArgs([...socket, '--', '--help'])).toEqual({
    socket,
    forwarded: ['--help'],
  })
  expect(splitFirewallArgs(['--offline', '--json'])).toEqual({
    socket: [],
    forwarded: ['--offline', '--json'],
  })
  expect(commands['npm']!.socketArgs!([...socket, ...forwarded])).toEqual(
    socket,
  )
})

it.each([
  ['--config', 'net.offline=true', 'build'],
  ['--config=net.offline=true', 'build'],
  ['-c', 'net.offline=true', 'build'],
])('forwards a leading Cargo option %s', async (...args) => {
  mockChild(0)
  await run('cargo', args)
  expect(spawn).toHaveBeenCalledWith('sfw', ['cargo', ...args], {
    stdio: 'inherit',
  })
})

it('keeps forwarded JSON output flags out of Socket errors', () => {
  expect(socketCommandArgs(commands, ['npm', 'ls', '--json'])).toEqual([])
  expect(socketCommandArgs(commands, ['config', 'get', '--json'])).toEqual([
    'config',
    'get',
    '--json',
  ])
})

it.each([
  ['SIGINT', 130],
  ['SIGHUP', 129],
  ['SIGTERM', 143],
] as const)('keeps the parent %s exit status', async (signal, status) => {
  mockChild(
    null,
    Object.assign(new Error('aborted', { cause: signal }), {
      code: 'ABORT_ERR',
    }),
  )
  await run('pip', [])
  expect(process.exitCode).toBe(status)
})

it('prints the command for a dry run without starting sfw', async () => {
  const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
  await run('cargo', ['--dry-run', 'build'])
  expect(log).toHaveBeenCalledWith('[DryRun] sfw cargo build')
  expect(spawn).not.toHaveBeenCalled()
})

it('tells the user how to install a missing sfw', async () => {
  mockChild(
    null,
    Object.assign(new Error('spawn sfw ENOENT'), {
      code: 'ENOENT',
      cmd: 'sfw',
    }),
  )
  await expect(run('pip', ['install'])).rejects.toThrow(
    new InputError('Install Socket Firewall (sfw) and put it on PATH.'),
  )
  expect(spawn).toHaveBeenCalledTimes(1)
})

it('keeps the sfw exit code on failure', async () => {
  mockChild(
    37,
    Object.assign(new Error('command failed'), {
      cmd: 'sfw',
      args: ['pip'],
      code: 37,
    }),
  )
  await run('pip', [])
  expect(process.exitCode).toBe(37)
})

it('reports failure if sfw exits without a status or signal', async () => {
  mockChild(null)
  await run('pip', [])
  expect(process.exitCode).toBe(1)
})

it('includes the OS name when it has no display label', () => {
  expect(firewallWrapperError('go', 'freebsd')).toContain(
    'cannot wrap go on freebsd',
  )
})

it('returns the shell exit status when sfw is interrupted', async () => {
  mockChild(null, new Error('interrupted'), 'SIGTERM')
  await run('pip', [])
  expect(process.exitCode).toBe(143)
})

it('preserves an unexpected launch error', async () => {
  const error = Object.assign(new Error('permission denied'), {
    code: 'EACCES',
  })
  mockChild(null, error)
  await expect(run('pip', [])).rejects.toBe(error)
})

it('keeps unsupported tools out of the root help', () => {
  for (const name of Object.keys(unsupported)) {
    expect(commands[name]!.hidden).toBe(true)
  }
})

it('keeps native-only commands out of the npm build', async () => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'false')
  try {
    vi.resetModules()
    const { commandsForBuild } = await import('../../../../src/commands.mts')
    const npmCommands: Record<string, CliSubcommand> = commandsForBuild()
    for (const name of shared) {
      expect(npmCommands[name]).toBeDefined()
      expect(npmCommands[name]!.group).toBeUndefined()
    }
    for (const name of [...nativeOnly, 'go', ...Object.keys(unsupported)]) {
      expect(npmCommands).not.toHaveProperty(name)
    }
  } finally {
    vi.unstubAllEnvs()
  }
})

it('cleans up the bundled Firewall when no installed copy exists', async () => {
  vi.mocked(isSea).mockReturnValueOnce(true)
  const bundled = path.join('fixture', 'sfw')
  vi.mocked(getBundledTool).mockResolvedValueOnce(bundled)
  vi.spyOn(which, 'sync').mockReturnValueOnce(null)
  mockChild(3)

  await run('npm', ['install'])

  expect(spawn).toHaveBeenCalledWith(
    bundled,
    ['npm', 'install'],
    expect.any(Object),
  )
  expect(cleanupBundledTool).toHaveBeenCalledExactlyOnceWith(bundled)
  expect(process.exitCode).toBe(3)
})
