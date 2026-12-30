import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdPatch } from '../../../../../src/commands/patch/cmd-patch.mts'
import {
  cleanupBundledTool,
  getBundledTool,
  isSea,
} from '../../../../../src/sea/runtime.mts'
import { spawnSync as runShim } from '../../../../../src/utils/spawn-sync.mts'

vi.mock(import('../../../../../src/utils/spawn-sync.mts'), () => ({
  spawnSync: vi.fn(),
}))
vi.mock(import('node:fs'), async original => {
  const actual = await original()
  return { ...actual, existsSync: vi.fn(actual.existsSync) }
})
vi.mock(import('node:child_process'), async original => ({
  ...(await original()),
  spawnSync: vi.fn(),
}))
vi.mock(import('../../../../../src/sea/runtime.mts'), async original => ({
  ...(await original()),
  cleanupBundledTool: vi.fn(),
  getBundledTool: vi.fn(),
  isSea: vi.fn(),
}))

const fixtureEnv = vi.hoisted(() => ({
  SOCKET_CLI_API_BASE_URL: 'https://example.invalid/v0/',
  SOCKET_CLI_API_PROXY: 'http://127.0.0.1:12345',
  SOCKET_CLI_API_TOKEN: 'synthetic-token',
  SOCKET_CLI_DEBUG: true,
  SOCKET_CLI_ORG_SLUG: 'fixture',
  SOCKET_CLI_SOCKET_PATCH_PATH: '',
  SOCKET_PATCH_PROXY_URL: 'http://127.0.0.1:23456',
}))

vi.mock(import('../../../../../src/constants.mts'), async original => {
  const actual = await original()
  return {
    ...actual,
    default: new Proxy(actual.default, {
      get(target, key, receiver) {
        return key === 'ENV'
          ? { ...target.ENV, ...fixtureEnv }
          : Reflect.get(target, key, receiver)
      },
    }),
  }
})

const launched = {
  output: [null, null, null],
  pid: 1,
  status: 0,
  signal: null,
  stderr: '',
  stdout: '',
}
let dir: string
let previousExitCode: typeof process.exitCode
const context = { parentName: 'socket' }

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'socket-patch-argv-'))
  previousExitCode = process.exitCode
  process.exitCode = 0
  fixtureEnv.SOCKET_CLI_SOCKET_PATCH_PATH = ''
  vi.resetAllMocks()
  vi.mocked(isSea).mockReturnValue(true)
  vi.mocked(getBundledTool).mockResolvedValue(path.join(dir, 'bundled-tool'))
  vi.mocked(spawnSync).mockReturnValue(launched)
  vi.mocked(runShim).mockReturnValue(launched)
})

afterEach(async () => {
  process.exitCode = previousExitCode
  vi.restoreAllMocks()
  await rm(dir, { force: true, recursive: true })
})

it.each([
  { args: ['self-update'] },
  { args: ['selfupdate'] },
  { args: ['self_update'] },
  { args: ['--update'] },
  { args: ['update'] },
  { args: ['socket-patch', 'upgrade'] },
])('rejects a bundled tool self-update via $args', async ({ args }) => {
  await expect(cmdPatch.run(args, import.meta, context)).rejects.toThrow(
    'self-update is unavailable',
  )
  expect(getBundledTool).not.toHaveBeenCalled()
  expect(spawnSync).not.toHaveBeenCalled()
})

it('launches a validated explicit tool and maps the API and proxy settings', async () => {
  const toolPath = path.join(dir, 'explicit-tool')
  await writeFile(toolPath, '', { mode: 0o755 })
  fixtureEnv.SOCKET_CLI_SOCKET_PATCH_PATH = toolPath
  const args = ['list', '--format=json']
  await cmdPatch.run(args, import.meta, context)

  expect(getBundledTool).not.toHaveBeenCalled()
  expect(cleanupBundledTool).not.toHaveBeenCalled()
  expect(spawnSync).toHaveBeenCalledExactlyOnceWith(toolPath, args, {
    stdio: 'inherit',
    env: expect.objectContaining({
      SOCKET_API_URL: 'https://example.invalid',
      SOCKET_API_TOKEN: 'synthetic-token',
      SOCKET_ORG_SLUG: 'fixture',
      SOCKET_PATCH_PROXY_URL: 'http://127.0.0.1:23456',
      HTTPS_PROXY: 'http://127.0.0.1:12345',
      SOCKET_PATCH_DEBUG: '1',
    }),
  })
})

it('rejects a directory passed as an explicit executable', async () => {
  fixtureEnv.SOCKET_CLI_SOCKET_PATCH_PATH = dir
  await expect(cmdPatch.run(['list'], import.meta, context)).rejects.toThrow(
    'existing executable file',
  )
  expect(spawnSync).not.toHaveBeenCalled()
})

it('propagates a nonzero status and always removes the bundled executable', async () => {
  vi.mocked(spawnSync).mockReturnValue({ ...launched, status: 7 })
  await cmdPatch.run(['list'], import.meta, context)
  expect(process.exitCode).toBe(7)
  expect(cleanupBundledTool).toHaveBeenCalledExactlyOnceWith(
    path.join(dir, 'bundled-tool'),
  )
})

it('removes the bundled executable when the process cannot start', async () => {
  const failure = new Error('executable unavailable')
  vi.mocked(spawnSync).mockReturnValue({ ...launched, error: failure })
  await expect(cmdPatch.run(['list'], import.meta, context)).rejects.toBe(
    failure,
  )
  expect(cleanupBundledTool).toHaveBeenCalledExactlyOnceWith(
    path.join(dir, 'bundled-tool'),
  )
})

it('removes the bundled executable before forwarding a signal', async () => {
  const order: string[] = []
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
    order.push('signal')
    return true
  })
  vi.mocked(cleanupBundledTool).mockImplementation(async () => {
    order.push('cleanup')
  })
  vi.mocked(spawnSync).mockReturnValue({
    ...launched,
    status: null,
    signal: 'SIGTERM',
  })

  await cmdPatch.run(['list'], import.meta, context)
  expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, 'SIGTERM')
  expect(order).toEqual(['cleanup', 'signal'])
})

it('uses the npm-installed patch shim outside the standalone build', async () => {
  vi.mocked(isSea).mockReturnValue(false)
  fixtureEnv.SOCKET_CLI_SOCKET_PATCH_PATH = path.join(
    dir,
    'ignored-sea-override',
  )
  await cmdPatch.run(['--version'], import.meta, context)
  expect(getBundledTool).not.toHaveBeenCalled()
  expect(spawnSync).not.toHaveBeenCalled()
  expect(runShim).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/(?:^|[\\/])socket-patch$/u),
    ['--version'],
    expect.objectContaining({ stdio: 'inherit' }),
  )
})

it('falls back to PATH when the npm-installed patch binary is absent', async () => {
  vi.mocked(isSea).mockReturnValue(false)
  vi.mocked(existsSync).mockReturnValue(false)

  await cmdPatch.run(['--version'], import.meta, context)

  expect(spawnSync).not.toHaveBeenCalled()
  expect(runShim).toHaveBeenCalledExactlyOnceWith(
    'socket-patch',
    ['--version'],
    expect.objectContaining({ stdio: 'inherit' }),
  )
})
