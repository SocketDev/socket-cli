import { EventEmitter } from 'node:events'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdNpx } from '../../../../../src/commands/npx/cmd-npx.mts'
import { cmdPnpm } from '../../../../../src/commands/pnpm/cmd-pnpm.mts'
import { cmdRawNpm } from '../../../../../src/commands/raw-npm/cmd-raw-npm.mts'
import { runRawNpm } from '../../../../../src/commands/raw-npm/run-raw-npm.mts'
import { cmdRawNpx } from '../../../../../src/commands/raw-npx/cmd-raw-npx.mts'
import { runRawNpx } from '../../../../../src/commands/raw-npx/run-raw-npx.mts'
import { cmdYarn } from '../../../../../src/commands/yarn/cmd-yarn.mts'
import constants, {
  DRY_RUN_BAILING_NOW,
} from '../../../../../src/constants.mts'
import { resetConfigForTesting } from '../../../../../src/utils/config.mts'
import { logger } from '../../../../../src/utils/logger.mts'

const mocks = vi.hoisted(() => ({
  raw: vi.fn(),
  load: vi.fn(),
  spawn: vi.fn(),
  start: vi.fn(),
  complete: vi.fn(),
}))

vi.mock('node:module', async original => {
  const module = await original<typeof import('node:module')>()
  return {
    ...module,
    createRequire(importMeta: string | URL) {
      return /\/commands\/(?:npx|pnpm|yarn)\/cmd-(?:npx|pnpm|yarn)\.mts$/u.test(
        String(importMeta),
      )
        ? mocks.load
        : module.createRequire(importMeta)
    },
  }
})

vi.mock(
  import('../../../../../src/utils/telemetry/integration.mts'),
  async original => ({
    ...(await original()),
    trackSubprocessStart: mocks.start,
    trackSubprocessExit: mocks.complete,
  }),
)

vi.mock('../../../../../src/shadow/npm/bin.mts', () => ({
  default: mocks.spawn,
}))
vi.mock('../../../../../src/shadow/npx/bin.mts', () => ({
  default: mocks.spawn,
}))
vi.mock('../../../../../src/shadow/pnpm/bin.mts', () => ({
  default: mocks.spawn,
}))
vi.mock('../../../../../src/shadow/yarn/bin.mts', () => ({
  default: mocks.spawn,
}))

vi.mock('../../../../../src/utils/spawn.mts', async original => ({
  ...(await original<typeof import('../../../../../src/utils/spawn.mts')>()),
  spawn: mocks.raw,
}))

let exitCode: typeof process.exitCode
let argv: string[]

beforeEach(() => {
  argv = process.argv
  exitCode = process.exitCode
  vi.clearAllMocks()
  vi.spyOn(logger, 'log').mockReturnValue(logger)
  mocks.load.mockReturnValue(mocks.spawn)
  mocks.start.mockResolvedValue(7)
})

afterEach(() => {
  resetConfigForTesting()
  process.exitCode = exitCode
  process.argv = argv
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(finish => {
    resolve = finish
  })
  return { promise, resolve }
}

const commands = [
  {
    name: 'npx',
    command: cmdNpx,
    shadow: () => constants.shadowNpxBinPath,
    forwardsConfig: true,
  },
  {
    name: 'pnpm',
    command: cmdPnpm,
    shadow: () => constants.shadowPnpmBinPath,
    forwardsConfig: false,
  },
  {
    name: 'yarn',
    command: cmdYarn,
    shadow: () => constants.shadowYarnBinPath,
    forwardsConfig: false,
  },
]

it.each(commands)(
  'passes the $name child exit code through after recording telemetry',
  async ({ command, forwardsConfig, name, shadow }) => {
    const child = new EventEmitter()
    const result = deferred()
    const telemetry = deferred()
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(vi.fn<() => never>())
    mocks.spawn.mockResolvedValue({
      spawnPromise: Object.assign(result.promise, { process: child }),
    })
    mocks.complete.mockReturnValue(telemetry.promise)

    const run = command.run(
      ['--config={}', 'exec', 'fixture', '--', '--example-flag'],
      import.meta,
      { parentName: 'socket' },
    )
    await vi.waitFor(() => expect(child.listenerCount('exit')).toBe(1))
    expect(mocks.load).toHaveBeenCalledWith(shadow())
    expect(mocks.spawn).toHaveBeenCalledWith(
      [
        ...(forwardsConfig ? ['--config={}'] : []),
        'exec',
        'fixture',
        '--',
        '--example-flag',
      ],
      { stdio: 'inherit' },
    )
    expect(mocks.start).toHaveBeenCalledWith(name)

    child.emit('exit', 23, null)
    result.resolve()
    await run
    expect(mocks.complete).toHaveBeenCalledWith(name, 7, 23)
    expect(exit).not.toHaveBeenCalled()
    telemetry.resolve()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledExactlyOnceWith(23))
  },
)

it.each(commands)(
  'forwards the $name child signal after recording telemetry',
  async ({ command, name }) => {
    const child = new EventEmitter()
    const result = deferred()
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    mocks.spawn.mockResolvedValue({
      spawnPromise: Object.assign(result.promise, { process: child }),
    })
    mocks.complete.mockResolvedValue(undefined)

    const run = command.run(['exec', 'fixture'], import.meta, {
      parentName: 'socket',
    })
    await vi.waitFor(() => expect(child.listenerCount('exit')).toBe(1))
    child.emit('exit', null, 'SIGTERM')
    result.resolve()
    await run
    expect(mocks.complete).toHaveBeenCalledWith(name, 7, null)
    await vi.waitFor(() =>
      expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, 'SIGTERM'),
    )
  },
)

it.each(commands)(
  'does not load the $name child during a dry run',
  async ({ command }) => {
    await command.run(['--dry-run', 'exec', 'fixture'], import.meta, {
      parentName: 'socket',
    })
    expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
    expect(mocks.load).not.toHaveBeenCalled()
    expect(mocks.start).not.toHaveBeenCalled()
  },
)

const shims = [
  ['npm', () => import('../../../../../src/npm-cli.mts')],
  ['npx', () => import('../../../../../src/npx-cli.mts')],
  ['pnpm', () => import('../../../../../src/pnpm-cli.mts')],
  ['yarn', () => import('../../../../../src/yarn-cli.mts')],
] as const

it.each(shims)(
  'preserves arguments, environment, and child termination in the %s executable',
  async (name, load) => {
    process.argv = ['node', name, 'exec', '--', '--example-flag']
    vi.stubEnv('SOCKET_TEST_SHIM_FORWARDING', 'fixture')
    const child = new EventEmitter()
    mocks.spawn.mockResolvedValue({
      spawnPromise: Object.assign(Promise.resolve(), { process: child }),
    })
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(vi.fn<() => never>())
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    await load()
    await vi.waitFor(() => expect(child.listenerCount('exit')).toBe(1))
    const [passed, options] = mocks.spawn.mock.lastCall ?? []
    expect(passed).toEqual(['exec', '--', '--example-flag'])
    expect(options?.stdio).toBe('inherit')
    if (name === 'npx') {
      expect(options?.cwd).toBeUndefined()
      expect(options?.env).toBeUndefined()
    } else {
      expect(options?.cwd).toBe(process.cwd())
      expect(options?.env?.SOCKET_TEST_SHIM_FORWARDING).toBe('fixture')
    }
    expect(process.exitCode).toBe(1)
    child.emit('exit', 19, null)
    expect(exit).toHaveBeenCalledExactlyOnceWith(19)
    child.emit('exit', null, 'SIGTERM')
    expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, 'SIGTERM')
  },
)

it.each([
  ['npm', runRawNpm],
  ['npx', runRawNpx],
] as const)(
  'passes raw %s arguments and process outcomes through',
  async (_name, runRaw) => {
    const child = new EventEmitter()
    const result = deferred()
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(vi.fn<() => never>())
    mocks.raw.mockReturnValue(Object.assign(result.promise, { process: child }))
    const args = ['--version']
    const running = runRaw(args)
    expect(mocks.raw).toHaveBeenCalledWith(expect.any(String), args, {
      shell: constants.WIN32,
      stdio: 'inherit',
    })
    child.emit('exit', 7, null)
    expect(exit).toHaveBeenCalledExactlyOnceWith(7)
    child.emit('exit', null, 'SIGTERM')
    expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, 'SIGTERM')
    result.resolve()
    await running
  },
)

it.each([
  ['npm', cmdRawNpm],
  ['npx', cmdRawNpx],
] as const)(
  'handles raw %s preview and delegates the original flags',
  async (_name, command) => {
    const context = { parentName: 'socket' }
    await command.run(['--dry-run', 'help'], import.meta, context)
    expect(logger.log).toHaveBeenCalledWith(DRY_RUN_BAILING_NOW)
    expect(mocks.raw).not.toHaveBeenCalled()
    const promise = Object.assign(Promise.resolve(), {
      process: new EventEmitter(),
    })
    mocks.raw.mockReturnValueOnce(promise)
    const args = ['help', '--', '--fixture']
    await command.run(args, import.meta, context)
    expect(mocks.raw).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      args,
      expect.objectContaining({ stdio: 'inherit' }),
    )
  },
)
