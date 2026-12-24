import { mkdir, realpath, rm } from 'node:fs/promises'
import path from 'node:path'

import { createTerminal } from '@termless/core'
import { createXtermBackend } from '@termless/xtermjs'
import { expect, onTestFinished } from 'vitest'

import { terminalSnapshotPaths } from '../../paths/terminal-tests.mts'
import {
  cliVersionRedactions,
  normalizeBackendOutput,
} from '../terminal/output.mts'
import {
  captureCheckpoint,
  createRecording,
  expectTerminalAnimation,
} from '../termless/animation.mts'

export interface NativeTestEnvironment {
  readonly appVersion: string
  readonly binary: string
  readonly nodeVersion: string
  readonly stage: string
}

export function readNativeTestEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): NativeTestEnvironment {
  const appVersion = env['SOCKET_CLI_NATIVE_TEST_VERSION']
  const binary = env['SOCKET_CLI_NATIVE_TEST_BINARY']
  const nodeVersion = env['SOCKET_CLI_NATIVE_TEST_NODE_VERSION']
  const stage = env['SOCKET_CLI_NATIVE_TEST_STAGE']
  if (!appVersion || !binary || !nodeVersion || !stage) {
    throw new Error(
      'Native test harness requires the binary, CLI and Node versions, and stage environment values. Run pnpm test:sea.',
    )
  }
  return { appVersion, binary, nodeVersion, stage }
}

export interface NativeTerminalFixture {
  readonly cwd: string
  readonly terminal: ReturnType<typeof createTerminal>
  readonly normalizer: ReturnType<typeof normalizeBackendOutput>
}

export function nativeFixturePathReplacements(cwd: string, actualCwd: string) {
  const socketJsonPaths = [cwd, actualCwd].flatMap(directory => {
    const trimmed = directory.replace(/[\\/]+$/, '')
    return [
      path.join(directory, 'socket.json'),
      `${trimmed}/socket.json`,
      `${trimmed}\\socket.json`,
    ]
  })
  return [
    ...new Set(socketJsonPaths),
    cwd,
    actualCwd,
    cwd.replaceAll('\\', '/'),
    actualCwd.replaceAll('\\', '/'),
  ].map(search => ({
    search,
    replacement: search.endsWith('socket.json')
      ? '<NATIVE_FIXTURE>/socket.json'
      : '<NATIVE_FIXTURE>',
  }))
}

export function nativeSpawnEnvironment(
  args: readonly string[],
  env: Record<string, string> = {},
): Record<string, string> {
  return {
    NO_COLOR: '',
    CI: '1',
    TERM: 'xterm-256color',
    ...(args.includes('--config') ? {} : { SOCKET_CLI_CONFIG: '{}' }),
    ...env,
  }
}

const fixtureRemovalOptions = {
  recursive: true,
  force: true,
  maxRetries: 5,
  retryDelay: 100,
}

export async function createNativeTerminalFixture(
  rows = 30,
  env: NodeJS.ProcessEnv = process.env,
  cols = 100,
  {
    normalize = true,
    normalizePatch = false,
  }: { normalize?: boolean; normalizePatch?: boolean } = {},
): Promise<NativeTerminalFixture> {
  const { appVersion, nodeVersion, stage } = readNativeTestEnvironment(env)
  const cwd = path.join(stage, 'f')
  await rm(cwd, fixtureRemovalOptions)
  await mkdir(cwd, { recursive: true })
  const backend = createXtermBackend()
  const actualCwd = await realpath(cwd)
  const replacements = [
    ...nativeFixturePathReplacements(cwd, actualCwd),
    ...cliVersionRedactions(appVersion),
    { search: `v${nodeVersion}`, replacement: 'v<NODE_VERSION>' },
    { search: nodeVersion, replacement: '<NODE_VERSION>' },
  ]
  // ConPTY can end a write on the last letter typed. Only patch snapshots
  // should hold a trailing "s" while waiting for the rest of "socket-patch.exe".
  if (normalizePatch) {
    replacements.push({
      search: 'socket-patch.exe',
      replacement: 'socket-patch',
    })
  }
  // ConPTY may wrap at the last column instead of sending a newline.
  // Shortening a path before layout shifts the hit targets on following rows.
  const normalizer = normalizeBackendOutput(
    backend,
    normalize ? replacements : [],
  )
  const terminal = createTerminal({ cols, rows, backend })
  onTestFinished(async () => {
    await terminal.close()
    await rm(cwd, fixtureRemovalOptions)
  })
  return { cwd, normalizer, terminal }
}

export async function captureFlow(options: {
  flow: string
  args: string[]
  expectedText: string
  exitCode: number
  rows?: number
  cols?: number
  checkpointName?: string
  env?: Record<string, string>
  prepare?: (fixture: NativeTerminalFixture) => Promise<void>
  verify?: (fixture: NativeTerminalFixture) => void | Promise<void>
}): Promise<void> {
  const { binary } = readNativeTestEnvironment()
  const {
    args,
    checkpointName = 'help',
    cols = 100,
    env = {},
    exitCode,
    expectedText,
    flow,
    rows = 12,
  } = options
  const fixture = await createNativeTerminalFixture(rows, process.env, cols, {
    normalizePatch: args[0] === 'patch',
  })
  await options.prepare?.(fixture)
  await fixture.terminal.spawn([binary, ...args], {
    cwd: fixture.cwd,
    env: nativeSpawnEnvironment(args, env),
  })
  // These commands exit on their own. Poll the process before reading the full
  // terminal so a missing diagnostic is reported with the actual exit and screen.
  await expect
    .poll(() => fixture.terminal.exitInfo, { timeout: 50_000 })
    .not.toBeNull()
  await fixture.terminal.waitForStable(200, 5_000)
  fixture.normalizer.flush()
  expect(fixture.terminal.exitInfo, fixture.terminal.screen.getText()).toBe(
    `exit=${exitCode}`,
  )
  expect(fixture.terminal.scrollback.getText().trim()).toBe('')
  expect(fixture.terminal.screen.getText()).toContain(expectedText)
  await options.verify?.(fixture)
  const checkpoint = await captureCheckpoint(fixture.terminal, checkpointName)
  await expectTerminalAnimation(createRecording([checkpoint]), {
    flow,
    ...terminalSnapshotPaths(),
    expectedSequence: [checkpointName],
  })
}
