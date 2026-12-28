import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { createTerminal } from '@termless/core'
import { createXtermBackend } from '@termless/xtermjs'
import { expect, onTestFinished, test, vi } from 'vitest'

import { terminalSnapshotPaths } from '../../scripts/paths/terminal-tests.mts'
import { nativeFixturePathReplacements } from '../../scripts/test/native/harness.mts'
import {
  cliVersionRedactions,
  normalizeBackendOutput,
} from '../../scripts/test/terminal/output.mts'
import {
  captureCheckpoint,
  createRecording,
  expectTerminalAnimation,
} from '../../scripts/test/termless/animation.mts'
import {
  blockLogoGap,
  headerRows,
  headerTextColumns,
} from '../../src/utils/terminal/header/block-logo.mts'

test('shows and cancels scan setup through the built socket CLI', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'socket-cli-'))
  const { version } = JSON.parse(
    await readFile(resolve('package.json'), 'utf8'),
  ) as { version: string }
  const backend = createXtermBackend()
  const normalizer = normalizeBackendOutput(backend, [
    ...nativeFixturePathReplacements(cwd, await realpath(cwd)),
    ...cliVersionRedactions(version),
  ])
  const terminal = createTerminal({ backend, cols: 128, rows: 30 })
  onTestFinished(async () => {
    await terminal.close()
    await rm(cwd, { recursive: true, force: true })
  })

  await terminal.spawn(
    [
      process.execPath,
      resolve('bin/cli.js'),
      'scan',
      'setup',
      '--config',
      '{}',
    ],
    {
      cwd,
      env: { CI: '1', VITEST: '', NO_COLOR: '', NO_UPDATE_NOTIFIER: '1' },
    },
  )
  await terminal.waitFor('Which scan command do you want to configure?', 30_000)
  await terminal.waitForStable(150, 10_000)
  const menu = await captureCheckpoint(terminal, 'menu')
  terminal.press('ArrowUp')
  await terminal.waitForStable(150, 10_000)
  terminal.press('Enter')
  await expect.poll(() => terminal.exitInfo, { timeout: 30_000 }).toBe('exit=0')
  await expect(readFile(join(cwd, 'socket.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
  normalizer.flush()
  const canceled = await captureCheckpoint(terminal, 'canceled')

  await expectTerminalAnimation(createRecording([menu, canceled]), {
    flow: 'npm-scan-setup',
    expectedSequence: ['menu', 'canceled'],
    ...terminalSnapshotPaths(),
  })
}, 60_000)

test('captures the resting three-row Unicode block fallback with terminal colors', async () => {
  const backend = createXtermBackend()
  const { version } = JSON.parse(
    await readFile(resolve('package.json'), 'utf8'),
  )
  const normalizer = normalizeBackendOutput(backend, [
    { search: `v${version}`, replacement: '<version>' },
  ])
  const terminal = createTerminal({ backend, cols: 100, rows: 160 })
  onTestFinished(async () => await terminal.close())
  const home = await realpath(await mkdtemp(join(tmpdir(), 'socket-header-')))
  onTestFinished(async () => await rm(home, { recursive: true, force: true }))
  const cwd = join(home, 'src', 'app')
  const settings = join(home, 'socket', 'settings')
  await Promise.all([
    mkdir(cwd, { recursive: true }),
    mkdir(settings, { recursive: true }),
  ])
  await writeFile(
    join(settings, 'config.json'),
    Buffer.from('{"defaultOrg":"acme"}').toString('base64'),
  )
  // The banner uses compact output whenever CI is present, even when empty.
  vi.stubEnv('CI', undefined)
  vi.stubEnv('NO_COLOR', undefined)
  onTestFinished(() => vi.unstubAllEnvs())
  await terminal.spawn(
    [process.execPath, resolve('bin/cli.js'), 'scan', 'create', '--help'],
    {
      cwd,
      env: {
        HOME: home,
        USERPROFILE: home,
        LOCALAPPDATA: home,
        XDG_DATA_HOME: home,
        VITEST: '',
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        TERM_PROGRAM: '',
        FORCE_COLOR: '3',
        SOCKET_CLI_API_TOKEN: '',
        SOCKET_CLI_CONFIG: '',
        SOCKET_CLI_NO_API_TOKEN: '',
        NO_UPDATE_NOTIFIER: '1',
      },
    },
  )
  await expect.poll(() => terminal.exitInfo, { timeout: 30_000 }).toBe('exit=0')
  normalizer.flush()
  // ConPTY may position the cursor between rows instead of emitting newlines.
  // Capture the rendered cells with their original colors on every platform.
  const details = [
    '<version> · org: acme (config.json) · no token',
    'socket scan create · cwd: ~/src/app',
    '',
  ]
  // Long help scrolls the header off screen. Use the same full buffer
  // as captureCheckpoint so its row numbers include scrollback.
  // ConPTY can move past a gap instead of printing spaces. Keep one
  // column per cell so the version stays at the exact expected offset.
  const rows = terminal
    .getRows()
    .map(row => row.map(cell => cell.char || ' ').join(''))
  const firstRow = rows.findIndex(row => row.includes('<version>'))
  expect(firstRow).toBeGreaterThanOrEqual(0)
  const gap = ' '.repeat(blockLogoGap)
  for (const [offset, detail] of details.entries()) {
    const cells = Array.from(rows[firstRow + offset]!)
    expect(cells.slice(0, headerTextColumns).join('')).toBe(headerRows[offset])
    expect(cells.slice(headerTextColumns).join('').trimEnd()).toBe(
      detail ? gap + detail : '',
    )
  }
  const dots = await captureCheckpoint(terminal, 'dots', {
    firstRow,
    rowCount: details.length,
  })
  await expectTerminalAnimation(createRecording([dots]), {
    flow: 'socket-header',
    expectedSequence: ['dots'],
    snapshotsDir: join(process.cwd(), 'test/snapshots/termless'),
    artifactsDir:
      process.env.SOCKET_CLI_NATIVE_TEST_ARTIFACTS ??
      join(process.cwd(), 'build/native-test-artifacts'),
  })
})
