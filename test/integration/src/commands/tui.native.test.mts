import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { expect, it, vi } from 'vitest'

import { createNativeTerminalFixture } from '../../../../scripts/test/native/harness.mts'
import { REDACTED } from '../../../../src/constants/redaction.mts'
import { type Ffi, bindings } from '../../../../src/sea/dialog/ffi.mts'
import { createSystemAppearanceReader } from '../../../../src/utils/terminal/appearance.mts'
import { blockRgb } from '../../../../src/utils/terminal/header/block-grid.mts'
import {
  headerRows,
  unicodeBlockArtwork,
} from '../../../../src/utils/terminal/header/block-logo.mts'
import { createTuiApiFixture } from '../../../lib/native/tui-api.mts'
import { createHelpComparison } from '../../../lib/termless/help-preview.mts'
import { openTuiTerminalEnv } from '../../../lib/termless/opentui-env.mts'
import {
  describeTuiSnapshots,
  headlessSession,
} from '../../../lib/termless/tui-snapshots.mts'

// eslint-disable-next-line no-control-regex -- Detect ANSI foreground and background colors.
const colorSequence = /\x1b\[(?:\d+;)*(?:[349]\d|10\d)(?:;\d+)*m/u
const helpBackground = { r: 24, g: 24, b: 27 }
const scrollShortcut = process.platform === 'darwin' ? 'fn+↑↓' : 'PgUp/PgDn'
const binary = process.env['SOCKET_CLI_NATIVE_TEST_BINARY']
if (!binary) {
  throw new Error('Use pnpm test:sea to run native CLI tests')
}

describeTuiSnapshots('sea', [binary], rows =>
  createNativeTerminalFixture(rows, process.env, 120),
)

// Hosted Windows runners can show a dialog without bringing it to the front.
// Check its title, owner and visibility without relying on input focus.
it.skipIf(process.platform !== 'win32').each([
  { title: 'Save CSV', args: ['images.csv'] },
  { title: 'Save optimized images', args: [] },
])(
  'opens and cancels the Windows $title dialog',
  async ({ args, title }) => {
    const user = bindings(
      process.getBuiltinModule('node:ffi') as Ffi,
      'user32.dll',
    )
    const find = user(
      'FindWindowExW',
      'pointer',
      'pointer',
      'pointer',
      'pointer',
      'buffer',
    )
    const owner = user('GetWindowThreadProcessId', 'u32', 'pointer', 'buffer')
    const visible = user('IsWindowVisible', 'i32', 'pointer')
    const post = user(
      'PostMessageW',
      'i32',
      'pointer',
      'u32',
      'pointer',
      'pointer',
    )
    const caption = Buffer.from(title + '\0', 'utf16le')
    const pid = Buffer.alloc(4)
    const result = promisify(execFile)(
      binary,
      ['sea', 'save-dialog', ...args],
      {
        timeout: 15_000,
        windowsHide: true,
      },
    )
    function findDialog() {
      let window = 0n
      while ((window = find(0n, window, 0n, caption))) {
        if (owner(window, pid) && pid.readUInt32LE() === result.child.pid) {
          return window
        }
      }
      return 0n
    }
    async function cancelDialog() {
      const window = await vi.waitUntil(findDialog, {
        timeout: 10_000,
        interval: 100,
      })
      await expect
        .poll(() => visible(window), {
          timeout: 3_000,
          message: title + ' opened but Windows never marked it visible',
        })
        .toBeTruthy()
      expect(findDialog(), 'Socket must still own the dialog').toBe(window)
      expect(
        post(window, 0x10, 0n, 0n),
        'Windows must accept WM_CLOSE',
      ).toBeTruthy()
    }
    try {
      const [{ stdout }] = await Promise.all([result, cancelDialog()])
      expect(stdout, 'Cancel must return no path').toBe('')
      expect(findDialog(), 'The dialog must close with its process').toBe(0n)
    } finally {
      if (result.child.exitCode === null) {
        result.child.kill()
      }
    }
  },
  20_000,
)

async function openImages(
  write: (folder: string) => Promise<void>,
  apply = false,
) {
  const { cwd, terminal } = await createNativeTerminalFixture(
    34,
    process.env,
    132,
    // Preserve cell positions when ConPTY wraps the path at the right edge.
    { normalize: process.platform !== 'win32' },
  )
  const folder = path.join(cwd, 'logos')
  await mkdir(folder)
  await write(folder)
  try {
    vi.stubEnv('CI', undefined)
    vi.stubEnv('NO_COLOR', undefined)
    await terminal.spawn(
      [
        binary,
        'optimize',
        '--images',
        './logos',
        '--header=full',
        ...(apply ? ['--write'] : []),
      ],
      {
        cwd,
        env: {
          ...openTuiTerminalEnv,
          ...headlessSession,
          SOCKET_CLI_CONFIG: '{}',
          NO_MOTION: '1',
          NO_UPDATE_NOTIFIER: '1',
        },
      },
    )
  } finally {
    vi.unstubAllEnvs()
  }
  await terminal.waitFor('After ↑', 10_000)
  terminal.type('\x1b[?997;1n')
  await terminal.waitForStable(250)
  return { terminal, folder }
}

it.skipIf(process.platform !== 'darwin')(
  'matches the image mockup when a row or its status icon is clicked',
  async () => {
    const { compareImageReasons } = await import(
      '../../../lib/termless/report-preview.mts'
    )
    const { folder, terminal } = await openImages(async dir => {
      await writeFile(path.join(dir, 'broken.svg'), '<svg><a></svg>')
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><text>Hello</text></svg>'
      await Promise.all(
        Array.from({ length: 32 }, (_, i) =>
          writeFile(path.join(dir, 'text' + i + '.svg'), svg),
        ),
      )
    })
    await compareImageReasons(terminal, folder)
    terminal.press('q')
    // The broken SVG still sets the exit code after the report is closed.
    await expect
      .poll(() => terminal.exitInfo, { timeout: 10_000 })
      .toBe('exit=1')
  },
  30_000,
)

it('keeps the image report open when a desktop dialog is unavailable', async () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24">\n    <path fill="#ffffff" d="M0 0L20 20H0Z"/>\n</svg>'
  const names = ['a.svg', 'b.svg', 'c.svg']
  const larger = svg.replace('<path', ' '.repeat(200) + '<path')
  const { folder, terminal } = await openImages(async dir => {
    await Promise.all(
      names.map((file, i) =>
        writeFile(path.join(dir, file), i === 1 ? larger : svg),
      ),
    )
  })
  const files = names.map(file => path.join(folder, file))
  await terminal.waitFor('all images (3) 💾', 10_000)
  expect(terminal.findText('Status ↑')).toBeFalsy()
  await terminal.waitFor('100% fit')
  const preview =
    process.platform === 'darwin'
      ? await import('../../../lib/termless/report-preview.mts').then(module =>
          module.compareImages(terminal, folder),
        )
      : undefined
  terminal.type('+')
  await terminal.waitFor('[+]')
  await expect.poll(() => terminal.findText('[+]')).toBeFalsy()
  terminal.type('-')
  await terminal.waitFor('75% fit')
  await preview?.zoomOut()
  terminal.type('+')
  await terminal.waitFor('100% fit')
  const savings = terminal.findText('Savings')!
  terminal.click(savings.col + 1, savings.row)
  await terminal.waitFor('Savings ↓')
  await preview?.sort()
  expect(terminal.findText('b.svg')!.row).toBeLessThan(
    terminal.findText('a.svg')!.row,
  )
  await expect
    .poll(() =>
      terminal.screen
        .getText()
        .split('\n')
        .find(line => line.includes('all images (3)')),
    )
    .toContain('csv')
  const all = terminal.findText('all images (3) 💾')!
  terminal.press('Enter')
  await terminal.waitFor('desktop session')
  terminal.press('ArrowDown')
  await expect.poll(() => terminal.findText('desktop session')).toBeFalsy()
  terminal.click(all.col + 1, all.row)
  await terminal.waitFor('desktop session')
  expect(await Promise.all(files.map(file => readFile(file, 'utf8')))).toEqual([
    svg,
    larger,
    svg,
  ])
  await quitTerminal(terminal)
}, 30_000)

it('matches the saved mockup after applying images with --write', async () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24">\n    <path fill="#ffffff" d="M0 0L20 20H0Z"/>\n</svg>'
  const { folder, terminal } = await openImages(async dir => {
    await writeFile(path.join(dir, 'a.svg'), svg)
    await mkdir(path.join(dir, '..', 'originals'))
    await writeFile(path.join(dir, '..', 'originals', 'a.svg'), svg)
  }, true)
  await terminal.waitFor('csv 💾')
  expect(terminal.findText('all images (')).toBeFalsy()
  expect((await readFile(path.join(folder, 'a.svg'))).length).toBeLessThan(
    svg.length,
  )
  if (process.platform === 'darwin') {
    const { compareImages } = await import(
      '../../../lib/termless/report-preview.mts'
    )
    await compareImages(terminal, path.join(folder, '..', 'originals'), true)
  }
  await quitTerminal(terminal)
}, 30_000)

it('shows the generated Unicode block fallback when graphics are unavailable', async () => {
  const { cwd, terminal } = await createNativeTerminalFixture(
    32,
    process.env,
    120,
  )
  try {
    vi.stubEnv('CI', undefined)
    vi.stubEnv('NO_COLOR', undefined)
    await terminal.spawn([binary, '--help', '--config', '{}'], {
      cwd,
      env: {
        ...openTuiTerminalEnv,
        TERM_PROGRAM: 'xterm',
        FORCE_COLOR: '3',
        NO_MOTION: '1',
        NO_UPDATE_NOTIFIER: '1',
      },
    })
  } finally {
    vi.unstubAllEnvs()
  }
  const boltRow = unicodeBlockArtwork.rows.findIndex(row =>
    row.some(cell => cell[2] !== undefined),
  )
  const boltColumn = unicodeBlockArtwork.rows[boltRow]!.findIndex(
    cell => cell[2] !== undefined,
  )
  const [r, g, b] = blockRgb(
    unicodeBlockArtwork.rows[boltRow]![boltColumn]![2]!,
  )
  const line = headerRows[boltRow]!.trimEnd()
  await terminal.waitFor(line, 10_000)
  const start = terminal.findText(line)!
  expect(terminal.cell(start.row, start.col + boltColumn).bg).toMatchObject({
    r,
    g,
    b,
  })
  await quitTerminal(terminal)
}, 15_000)

it('prints full help and exits in an agent TTY', async () => {
  const { cwd, terminal } = await createNativeTerminalFixture(
    150,
    process.env,
    140,
  )
  try {
    vi.stubEnv('CI', undefined)
    vi.stubEnv('NO_COLOR', undefined)
    await terminal.spawn([binary, '--help'], {
      cwd,
      env: {
        ...openTuiTerminalEnv,
        CODEX_THREAD_ID: 'test-thread',
        FORCE_COLOR: '3',
        TERM_PROGRAM: 'iTerm.app',
        TERM_PROGRAM_VERSION: '3.7.10',
        SOCKET_CLI_NO_API_TOKEN: '1',
        SOCKET_CLI_CONFIG: '{}',
        NO_UPDATE_NOTIFIER: '1',
      },
    })
  } finally {
    vi.unstubAllEnvs()
  }
  await expect.poll(() => terminal.exitInfo, { timeout: 10_000 }).toBe('exit=0')
  const text = terminal.screen.getText()
  expect(text).toContain(`socket · v${REDACTED} · no org · token disabled`)
  expect(terminal.output.getText()).not.toMatch(colorSequence)
  expect(terminal.output.getText()).not.toContain('\x1b_G')
  expect(text).toContain('Environment variables')
  expect(text).toContain('Debug settings')
  expect(terminal.output.getText()).not.toContain('\x1b[?1049h')
}, 15_000)

it.each([
  ['flag', ['--no-interactive'], {}],
  ['short flag', ['-n'], {}],
  ['CI', [], { CI: '1' }],
  ['agent', [], { AI_AGENT: '1' }],
] as const)(
  'skips login prompts in a TTY for %s',
  async (_, args, env) => {
    const { cwd, terminal } = await createNativeTerminalFixture(
      32,
      process.env,
      140,
    )
    try {
      vi.stubEnv('CI', undefined)
      await terminal.spawn([binary, 'login', '--api-token', ...args], {
        cwd,
        env: { ...openTuiTerminalEnv, SOCKET_CLI_CONFIG: '{}', ...env },
      })
    } finally {
      vi.unstubAllEnvs()
    }
    await expect.poll(() => terminal.exitInfo, { timeout: 10000 }).toBeTruthy()
    expect(terminal.screen.getText()).toContain(
      'For scripts, set SOCKET_CLI_API_TOKEN.',
    )
    expect(terminal.output.getText()).not.toContain('\x1b[?1049h')
  },
  15000,
)

it.each([
  ['no color', { NO_COLOR: '1' }, 100],
  ...(process.platform === 'win32'
    ? []
    : [['Linux console', {}, 100] as const]),
  ['narrow screen', {}, 60],
] as const)(
  'prints help without a browser for %s',
  async (mode, env, width) => {
    const { cwd, terminal } = await createNativeTerminalFixture(
      100,
      process.env,
      width,
    )
    try {
      vi.stubEnv('CI', undefined)
      vi.stubEnv('NO_COLOR', undefined)
      // The PTY sets TERM on launch. Override it inside the terminal.
      const prefix =
        mode === 'Linux console' ? ['/usr/bin/env', 'TERM=linux'] : []
      await terminal.spawn([...prefix, binary, '--help'], {
        cwd,
        env: { ...openTuiTerminalEnv, SOCKET_CLI_NO_API_TOKEN: '1', ...env },
      })
    } finally {
      vi.unstubAllEnvs()
    }
    await expect
      .poll(() => terminal.exitInfo, { timeout: 10000 })
      .toBe('exit=0')
    expect(terminal.output.getText()).toContain('--help-text')
    expect(terminal.output.getText()).not.toContain('\x1b[?1049h')
  },
  15000,
)

it('prints the compact header in CI even in a graphics-capable terminal', async () => {
  const { cwd, normalizer, terminal } = await createNativeTerminalFixture(
    34,
    process.env,
    140,
  )
  vi.stubEnv('NO_COLOR', undefined)
  try {
    await terminal.spawn([binary, 'config', '--help', '--config', '{}'], {
      cwd,
      env: {
        ...openTuiTerminalEnv,
        CI: '1',
        FORCE_COLOR: '3',
        SOCKET_CLI_NO_API_TOKEN: '1',
        TERM_PROGRAM: 'iTerm.app',
        TERM_PROGRAM_VERSION: '3.7.9',
      },
    })
  } finally {
    vi.unstubAllEnvs()
  }
  await expect.poll(() => terminal.exitInfo, { timeout: 10_000 }).toBe('exit=0')
  await terminal.waitForStable(150, 5_000)
  normalizer.flush()
  // ConPTY may position text with cursor controls instead of newlines.
  const [header] = terminal.screen.getLines()
  expect(header?.trimEnd()).toBe(
    `socket config · v${REDACTED} · no org · token disabled`,
  )
  expect(terminal.output.getText()).not.toMatch(colorSequence)
})

it('colors the compact status for an interactive terminal', async () => {
  const { cwd, terminal } = await createNativeTerminalFixture(
    32,
    process.env,
    120,
  )
  try {
    vi.stubEnv('CI', undefined)
    vi.stubEnv('NO_COLOR', undefined)
    await terminal.spawn([binary, '--help', '--header=compact'], {
      cwd,
      env: {
        ...openTuiTerminalEnv,
        FORCE_COLOR: '3',
        NO_UPDATE_NOTIFIER: '1',
        SOCKET_CLI_CONFIG: '{}',
        SOCKET_CLI_NO_API_TOKEN: '1',
        VITEST: '',
      },
    })
  } finally {
    vi.unstubAllEnvs()
  }
  await terminal.waitFor('no org · token disabled', 10_000)
  const org = terminal.findText('no org')!
  const disabled = terminal.findText('disabled')!
  expect(org.row).toBe(disabled.row)
  expect(terminal.cell(org.row, org.col).fg).toMatchObject({
    r: 153,
    g: 152,
    b: 159,
  })
  expect(terminal.cell(disabled.row, disabled.col).fg).toMatchObject({
    r: 255,
    g: 113,
    b: 107,
  })
  await quitTerminal(terminal)
}, 15_000)

it('shimmers while the audit request is pending and stops when the table opens', async () => {
  let release!: () => void
  const pending = new Promise<void>(resolve => {
    release = resolve
  })
  const api = await createTuiApiFixture(pending)
  try {
    const { cwd, terminal } = await createNativeTerminalFixture(
      34,
      process.env,
      240,
    )
    try {
      for (const key of ['CI', 'NO_COLOR', 'NO_MOTION']) {
        vi.stubEnv(key, undefined)
      }
      await terminal.spawn([binary, 'audit-log', '--org', 'fixture-org'], {
        cwd,
        env: {
          ...openTuiTerminalEnv,
          TERM_PROGRAM: 'xterm',
          FORCE_COLOR: '3',
          HTTP_PROXY: '',
          HTTPS_PROXY: '',
          http_proxy: '',
          https_proxy: '',
          SOCKET_CLI_API_PROXY: '',
          SOCKET_SECURITY_API_PROXY: '',
          NODE_EXTRA_CA_CERTS: api.caFile,
          SOCKET_CLI_API_BASE_URL: api.baseUrl,
          SOCKET_CLI_API_TOKEN: 'sktsec_local-fixture-token',
          SOCKET_CLI_CONFIG: '{}',
          NO_UPDATE_NOTIFIER: '1',
          VITEST: '',
        },
      })
    } finally {
      vi.unstubAllEnvs()
    }
    await expect
      .poll(() => terminal.screen.getText(), { timeout: 6000 })
      .toContain('Requesting audit log')
    expect(terminal.screen.getText()).toContain('(env)')
    expect(terminal.screen.getText()).toContain('│ override: SOCKET_CLI_CONFIG')
    const topRow = headerRows[0]
    // The shield changes glyphs as particles move. Locate the row by its letters.
    const letters = Array.from(topRow!)
      .slice(unicodeBlockArtwork.wordColumn)
      .join('')
      .trimEnd()
    const header = terminal.findText(letters)
    expect(header).toBeTruthy()
    const { row } = header!
    const col = 0
    const readColor = (column: number) => {
      const color = terminal.cell(row, column).fg
      return color ? `${color.r},${color.g},${color.b}` : undefined
    }
    const groups = Array.from(topRow.matchAll(/\S+/gu), match =>
      Array.from(match[0], (_, offset) => {
        const column =
          col + Array.from(topRow.slice(0, match.index)).length + offset
        return { color: readColor(column), column }
      }),
    )
    expect(groups.every(group => group.every(cell => cell.color))).toBe(true)
    // Observe the shield and all letter groups together. The sweep can cross
    // multiple groups between polls, especially under load.
    const changedGroups = new Set<number>()
    await expect
      .poll(
        () => {
          if (!terminal.screen.getLines()[row]?.includes(letters)) {
            return changedGroups.size
          }
          for (let i = 0; i < groups.length; i += 1) {
            if (
              groups[i]!.some(({ color, column }) => {
                const current = readColor(column)
                return current !== undefined && current !== color
              })
            ) {
              changedGroups.add(i)
            }
          }
          return changedGroups.size
        },
        { interval: 20, timeout: 6000 },
      )
      .toBe(groups.length)
    expect(terminal.screen.getText()).toContain('Requesting audit log')
    release()
    await terminal.waitFor('fixture@example.invalid', 10_000)
    await terminal.waitForStable(300)
    await quitTerminal(terminal)
  } finally {
    release()
    await api.close()
  }
}, 30_000)

async function openGraphicHelp(height = 30, theme?: 'light' | 'dark') {
  const { cwd, terminal } = await createNativeTerminalFixture(
    height,
    process.env,
    160,
  )
  try {
    for (const key of ['CI', 'NO_COLOR', 'NO_MOTION', 'TMUX', 'STY']) {
      vi.stubEnv(key, undefined)
    }
    await terminal.spawn([binary, '--help', '--config', '{}'], {
      cwd,
      env: {
        ...openTuiTerminalEnv,
        FORCE_COLOR: '3',
        VITEST: '',
        SOCKET_CLI_CONFIG: '{}',
        NO_UPDATE_NOTIFIER: '1',
        SOCKET_CLI_NO_API_TOKEN: '1',
        TERM_PROGRAM: 'iTerm.app',
        TERM_PROGRAM_VERSION: '3.7.9',
        // With no local appearance override, the console can report either theme.
        ...(theme && { SSH_TTY: '/dev/pts/1' }),
      },
    })
  } finally {
    vi.unstubAllEnvs()
  }
  await terminal.waitFor('▼ Scan project', 10_000)
  await terminal.waitFor('Optimize deps')
  if (theme) {
    terminal.type(theme === 'light' ? '\x1b[?997;2n' : '\x1b[?997;1n')
    const heading = terminal.findText('▼ Scan project')!
    await expect
      .poll(() => terminal.cell(heading.row, heading.col).fg)
      .toMatchObject(
        theme === 'light'
          ? { r: 127, g: 180, b: 223 }
          : { r: 227, g: 193, b: 255 },
      )
  }
  return terminal
}

it.skipIf(process.platform !== 'darwin')(
  'switches hover halfway through a shared padding cell in iTerm',
  async () => {
    const terminal = await openGraphicHelp()
    const scan = terminal.findText('▶ socket scan')!
    const ci = terminal.findText('▶ socket ci')!
    terminal.type('\x1b]1337;ReportCellSize=20;10;2\x1b\\')
    await expect
      .poll(() => terminal.output.getText().includes('\x1b[?1016h'))
      .toBe(true)
    const mint = { r: 146, g: 219, b: 210 }
    // Stay far to the right of both labels. Only the sub-cell Y changes.
    const move = (offset: number) =>
      terminal.type(`\x1b[<35;1401;${(ci.row - 1) * 20 + offset + 1}M`)
    move(9)
    await expect
      .poll(() => terminal.cell(scan.row, scan.col).fg)
      .toMatchObject(mint)
    move(10)
    await expect
      .poll(() => terminal.cell(ci.row, ci.col).fg)
      .toMatchObject(mint)
    move(9)
    await expect
      .poll(() => terminal.cell(scan.row, scan.col).fg)
      .toMatchObject(mint)
    const click = `\x1b[<0;1401;${(ci.row - 1) * 20 + 11}`
    terminal.type(click + 'M' + click + 'm')
    await terminal.waitFor('▼ socket ci')
    await quitTerminal(terminal)
    expect(terminal.output.getText()).toContain('\x1b[?1016l')
  },
  15_000,
)

it.skipIf(process.platform !== 'darwin')(
  'keeps hover, copy and navigation working after theme changes in iTerm',
  async () => {
    const terminal = await openGraphicHelp(30, 'dark')
    const heading = terminal.findText('▼ Scan project')!
    const ci = terminal.findText('▶ socket ci')!
    const command = terminal.findText('socket --help')!
    terminal.type('\x1b]1337;ReportCellSize=20;10;2\x07')
    // iTerm uses the last requested SGR format (1006 cells or 1016 pixels).
    const inPixels = () => {
      const text = terminal.output.getText()
      return text.lastIndexOf('\x1b[?1016h') > text.lastIndexOf('\x1b[?1006h')
    }
    await expect.poll(inPixels).toBe(true)
    async function switchTheme(mode: 1 | 2) {
      terminal.type(`\x1b[O\x1b[?997;${mode}n\x1b[I`)
      await expect
        .poll(() => terminal.cell(heading.row, heading.col).fg)
        .toMatchObject(
          mode === 2 ? { r: 127, g: 180, b: 223 } : { r: 227, g: 193, b: 255 },
        )
      await expect.poll(inPixels).toBe(true)
      terminal.type(`\x1b[<35;1401;${ci.row * 20 + 1}M`)
      await expect
        .poll(() => terminal.cell(ci.row, ci.col).fg)
        .toMatchObject({ r: 146, g: 219, b: 210 })
      terminal.type('\x1b[<35;1;1M')
    }
    await switchTheme(2)
    await switchTheme(1)
    const press = `\x1b[<8;${command.col * 10 + 1};${command.row * 20 + 1}`
    terminal.type(press + 'M' + press + 'm')
    await terminal.waitFor('Copied!')
    terminal.press('ArrowDown')
    await terminal.waitFor('▼ Fix vulns')
    await quitTerminal(terminal)
  },
  15_000,
)

it.skipIf(process.platform !== 'darwin')(
  'shows help while OpenTUI animates the graphic logo',
  async () => {
    const terminal = await openGraphicHelp()
    const light = (await createSystemAppearanceReader()?.()) === 'light'
    const rows = terminal.screen.getText().split('\n')
    expect(rows.filter(line => line.includes('╭'))).toHaveLength(1)
    const border = rows.findIndex(line => line.startsWith('╭─ Help '))
    expect(border).toBeGreaterThan(terminal.findText('socket --help')!.row)
    expect(rows[border + 1]).toMatch(/^│ +│$/u)
    const keys = rows.findIndex(line => line.includes('q/esc Quit'))
    expect(keys).toBe(rows.findIndex(line => line.startsWith('╰')) - 2)
    expect(rows[keys - 1]).toMatch(/^│ +│$/u)
    expect(rows[keys + 1]).toMatch(/^│ +│$/u)
    expect(rows.join('\n')).toContain(' · no org · token disabled')
    expect(rows.join('\n')).not.toContain('SOCKET_CLI_NO_API_TOKEN')
    expect(terminal.findText('socket --help')).toMatchObject({ col: 42 })
    const first = terminal.findText('Scan project')!
    const second = terminal.findText('Fix vulns')!
    const third = terminal.findText('Optimize deps')!
    const scan = terminal.findText('▶ socket scan')!
    const ci = terminal.findText('▶ socket ci')!
    expect(scan.col - terminal.findText('▼ Scan project')!.col).toBe(2)
    expect(scan.row - first.row).toBe(2)
    expect(ci.row - scan.row).toBe(2)
    expect(second.row - ci.row).toBe(2)
    expect(second.col).toBe(first.col)
    expect(third.row - second.row).toBe(2)
    // Only the middle row has a cell background. The transparent graphic
    // fills the inner halves of the adjacent rows up to the rounded edge.
    const fill = light ? { r: 35, g: 46, b: 57 } : { r: 41, g: 32, b: 46 }
    expect(terminal.cell(first.row, first.col).bg).toMatchObject(fill)
    expect(terminal.cell(first.row - 1, first.col).bg).toMatchObject(
      helpBackground,
    )
    expect(terminal.cell(first.row + 1, first.col).bg).toMatchObject(
      helpBackground,
    )
    await expect
      .poll(() => terminal.output.getText().includes(',r=3,z=-1,C=1,'))
      .toBe(true)
    for (const [text, r, g, b] of [
      ['no org', 153, 152, 159],
      ['disabled', 255, 113, 107],
      ['cwd:', 153, 152, 159],
      [scrollShortcut, 146, 219, 210],
      ['Move', 187, 179, 190],
    ] as const) {
      const match = terminal.findText(text)
      expect(match, text).toBeTruthy()
      expect(terminal.cell(match!.row, match!.col).fg).toMatchObject({
        r,
        g,
        b,
      })
    }
    expect(terminal.screen.getText()).toContain('socket --help · cwd:')
    await expect
      .poll(
        () => {
          const output = terminal.output.getText()
          const afterHelp = output.slice(output.indexOf('Scan project'))
          return afterHelp.split('\x1b_Ga=p,').length - 1
        },
        { timeout: 5000 },
      )
      .toBeGreaterThan(2)
    terminal.press('ArrowRight')
    // Approach through the shared edge, well past the description.
    const move = (row: number, col = 140) =>
      terminal.type(`\x1b[<35;${col + 1};${row + 1}M`)
    const mint = { r: 146, g: 219, b: 210 }
    move(scan.row)
    move(ci.row - 1)
    await expect
      .poll(() => terminal.cell(ci.row, ci.col).fg)
      .toMatchObject(mint)
    move(ci.row)
    move(second.row - 1)
    await expect
      .poll(() => terminal.cell(second.row, second.col).fg)
      .toMatchObject(mint)
    move(second.row)
    move(ci.row + 1, ci.col - 1)
    await expect
      .poll(() => terminal.cell(ci.row, ci.col).fg)
      .toMatchObject({
        r: 146,
        g: 219,
        b: 210,
      })
    // Only the text line gets a cell fill. Graphics round the edges above and below.
    expect(terminal.cell(ci.row + 1, ci.col).bg).toMatchObject(helpBackground)
    expect(terminal.cell(ci.row - 1, ci.col).bg).toMatchObject(helpBackground)
    await quitTerminal(terminal)
    const output = terminal.output.getText()
    const helpAt = output.indexOf('Scan project')
    expect(helpAt).toBeGreaterThan(-1)
    const graphicCommands = output
      .slice(helpAt)
      .split('\x1b_G')
      .filter(command => /^a=[Ttp],/u.test(command))
    expect(graphicCommands.length).toBeGreaterThan(2)
    const preview = output.indexOf('\x1b_Ga=T,f=100,')
    expect(preview).toBeGreaterThan(-1)
    expect(preview).toBeLessThan(output.indexOf('\x1b_Ga=t,f=100,'))
    const exit = output.lastIndexOf('\x1b[?1049l')
    expect(exit).toBeGreaterThan(helpAt)
    expect(output.slice(exit)).not.toContain('\x1b_Ga=T,')
    expect(terminal.screen.getText()).not.toContain('socket --help · cwd:')
    expect(output).not.toContain(headerRows[0])
  },
  30_000,
)

it.skipIf(process.platform !== 'darwin').each(['light', 'dark'] as const)(
  'matches the %s help mockup pixels and keeps its scrollbar clear of rows',
  async theme => {
    const terminal = await openGraphicHelp(24, theme)
    await terminal.waitFor('↑↓')
    const arrows = terminal.findText('↑↓')!
    terminal.press('ArrowDown')
    await terminal.waitFor('▶ socket patch')
    await expect
      .poll(() => terminal.cell(arrows.row, arrows.col + 1).fg)
      .toMatchObject({ r: 146, g: 219, b: 210 })
    const compare = await createHelpComparison(terminal, theme)
    await compare('category')
    terminal.press('ArrowRight')
    await terminal.waitForStable(100)
    await compare('focus')
    const patch = terminal.findText('▶ socket patch')!
    terminal.type(`\x1b[<35;${patch.col + 1};${patch.row + 1}M`)
    await terminal.waitForStable(100)
    await compare('hover')
    terminal.press('Enter')
    await terminal.waitFor('▼ socket fix')
    await terminal.waitForStable(100)
    await compare('expanded')
    await quitTerminal(terminal)
  },
  60_000, // Cold Chromium startup and four pixel comparisons on a shared runner.
)

it.skipIf(process.platform !== 'darwin')(
  'switches both ways while local help stays open',
  async () => {
    const terminal = await openGraphicHelp()
    const heading = terminal.findText('▼ Scan project')!
    const color = () => terminal.cell(heading.row, heading.col).fg
    terminal.type('\x1b[?997;1n')
    await expect.poll(color).toMatchObject({ r: 227, g: 193, b: 255 })
    terminal.type('\x1b[?997;2n')
    await expect.poll(color).toMatchObject({ r: 127, g: 180, b: 223 })
    expect(terminal.findText('▼ Scan project')).toEqual(heading)
    await quitTerminal(terminal)
  },
  10_000,
)

async function openInteractiveHelp(height = 18) {
  const { cwd, terminal } = await createNativeTerminalFixture(
    height,
    process.env,
    100,
    {
      normalize: false,
    },
  )
  try {
    vi.stubEnv('CI', undefined)
    vi.stubEnv('NO_COLOR', undefined)
    await terminal.spawn([binary, '--help'], {
      cwd,
      env: {
        ...openTuiTerminalEnv,
        SSH_TTY: '/dev/pts/1',
        SOCKET_CLI_NO_API_TOKEN: '1',
      },
    })
  } finally {
    vi.unstubAllEnvs()
  }
  await terminal.waitFor('socket ci', 10_000)
  expect(terminal.screen.getText()).not.toContain('socket patch')
  await terminal.waitFor(scrollShortcut)
  return terminal
}

type HelpTerminal = Awaited<ReturnType<typeof openInteractiveHelp>>

async function quitTerminal(terminal: HelpTerminal) {
  terminal.press('q')
  // ConPTY can report the process exit after the last frame is drawn.
  await expect.poll(() => terminal.exitInfo, { timeout: 10_000 }).toBe('exit=0')
}

async function checkHelpHover(terminal: HelpTerminal) {
  const active = terminal.findText('Scan project')!
  const target = terminal.findText('Fix vulns')!
  const selectedColor = () => terminal.cell(active.row, active.col).bg
  const selected = { r: 41, g: 32, b: 46 }
  const hoverFill = { r: 52, g: 52, b: 56 }
  const rowColors = () => ({
    text: terminal.cell(target.row, target.col).bg,
    padding: terminal.cell(target.row, target.col + 30).bg,
  })
  const inactive = { text: helpBackground, padding: helpBackground }
  expect(rowColors()).toEqual(inactive)
  expect(selectedColor()).toMatchObject(selected)
  // Termless mouseMove sends a drag (32). SGR 35 moves with no button held.
  const hover = ({ col, row }: { col: number; row: number }) =>
    terminal.type(`\x1b[<35;${col + 1};${row + 1}M`)
  hover(target)
  await expect.poll(rowColors).toEqual({ text: hoverFill, padding: hoverFill })
  expect(selectedColor()).toMatchObject(selected)
  expect(terminal.cell(target.row, target.col).fg).toMatchObject({
    r: 146,
    g: 219,
    b: 210,
  })
  hover(active)
  await expect.poll(rowColors).toEqual(inactive)
}

it('copies the help command with a click and keeps row hover working', async () => {
  const terminal = await openInteractiveHelp()
  const match = terminal.findText('socket --help')!
  const line = terminal.screen.getText().split('\n')[match.row]!
  // Termless finds text by JS string offset. Each logo glyph takes one cell.
  const command = { ...match, col: Array.from(line.slice(0, match.col)).length }
  const commandCell = () => terminal.cell(command.row, command.col)
  const idle = commandCell().underline
  const hover = (col: number) =>
    terminal.type(`\x1b[<35;${col + 1};${command.row + 1}M`)
  hover(command.col)
  await expect.poll(() => commandCell().underline).toBe('dotted')
  expect(commandCell().fg).toMatchObject({ r: 146, g: 219, b: 210 })
  expect(terminal.cell(command.row, command.col - 1).underline).toBe(idle)
  expect(
    terminal.cell(command.row, command.col + 'socket --help'.length).underline,
  ).toBe(idle)
  await terminal.waitFor('Click to copy')
  expect(terminal.clipboardWrites).toEqual([])
  hover(command.col + 'socket --help'.length)
  await expect.poll(() => commandCell().underline).toBe(idle)
  hover(command.col)
  await expect.poll(() => commandCell().underline).toBe('dotted')
  terminal.click(command.col, command.row)
  await terminal.waitFor('Copied!')
  for (let i = 0; i < 'socket --help'.length; i++) {
    expect(
      terminal.cell(command.row, command.col + i).underline,
      `cell ${i}`,
    ).toBe(idle)
  }
  expect(terminal.clipboardWrites).toEqual(['socket --help'])
  terminal.click(command.col + 2, command.row)
  await expect
    .poll(() => terminal.clipboardWrites)
    .toEqual(['socket --help', 'socket --help'])
  await checkHelpHover(terminal)
  await quitTerminal(terminal)
})

it('browses command flags with the keyboard and mouse without running the command', async () => {
  const terminal = await openInteractiveHelp(24)
  await terminal.waitFor('⇄ Expand')
  await terminal.waitFor('↵ Details')
  for (let i = 0; i < 3; i++) {
    terminal.press('ArrowDown')
  }
  await terminal.waitFor('▶ socket deps')
  terminal.press('ArrowRight')
  const mint = { r: 146, g: 219, b: 210 }
  const focusEdge = () => {
    const label = terminal.findText('▶ socket package')!
    return terminal.cell(label.row - 1, label.col).fg
  }
  await expect.poll(focusEdge).toMatchObject(mint)
  const next = terminal.findText('▶ socket deps')!
  expect(next.row - terminal.findText('▶ socket package')!.row).toBe(3)
  terminal.type(`\x1b[<35;${next.col + 1};${next.row + 1}M`)
  await expect
    .poll(() => terminal.cell(next.row, next.col).bg)
    .toMatchObject({ r: 52, g: 52, b: 56 })
  expect(terminal.cell(next.row, next.col).fg).toMatchObject(mint)
  expect(focusEdge()).toMatchObject(mint)
  terminal.press('ArrowDown')
  terminal.press('Enter')
  await terminal.waitFor('▼ socket deps')
  await terminal.waitFor('--purls')
  expect(terminal.screen.getText()).toContain('--markdown')
  terminal.press('ArrowLeft')
  await terminal.waitFor('▶ socket deps')
  expect(terminal.screen.getText()).not.toContain('--purls')
  const row = terminal.findText('socket deps')!
  terminal.click(row.col + 2, row.row)
  await terminal.waitFor('--purls')
  terminal.press('Escape')
  await terminal.waitFor('▶ socket deps')
  terminal.press('ArrowLeft')
  terminal.press('ArrowUp')
  await terminal.waitFor('▼ Optimize deps')
  await quitTerminal(terminal)
})

it.skipIf(process.platform !== 'darwin')(
  'restores help text, logo and selection in one update after resizing',
  async () => {
    const terminal = await openGraphicHelp(36, 'dark')
    terminal.press('ArrowRight')
    terminal.press('Enter')
    // A still preview can also use a=p. Wait for the animated sheet's
    // second crop before testing reuse across a resize.
    await expect
      .poll(() => terminal.output.getText().includes(',p=2,x='))
      .toBe(true)
    const description = 'Run a scan and report'
    const column = () => terminal.findText(description)?.col
    const before = 103
    await expect.poll(column).toBe(before)
    const start = terminal.output.getText().length
    terminal.resize(120, 36)
    terminal.resize(100, 36)
    terminal.resize(136, 36)
    await expect.poll(column).toBe(before - 24)
    expect(
      terminal.screen.getLines().find(line => line.startsWith('╭─ Help ')),
    ).toMatch(/^╭.{134}╮$/u)
    const restored = () => terminal.output.getText().slice(start)
    // An expanded command can scroll to the top of the viewport. Its
    // selection then loses the top 16 pixels, leaving two visible rows.
    const selection = /,(?:y=16,h=32,c=\d+,r=2|c=\d+,r=3),z=-1,C=1,/u
    function restoredFrame() {
      const output = restored()
      const clear = output.indexOf('\x1b[2K')
      if (clear < 0) {
        return
      }
      for (const update of output.slice(clear).split('\x1b[?2026h').slice(1)) {
        const end = update.indexOf('\x1b[?2026l')
        if (end >= 0) {
          const frame = update.slice(0, end)
          if (frame.includes(description) && selection.test(frame)) {
            return frame
          }
        }
      }
    }
    await expect.poll(restoredFrame).toBeDefined()
    const frame = restoredFrame()!
    expect(restored()).not.toContain('\x1b[2J')
    const upload = '\x1b_Ga=t,f=100,'
    expect(restored()).not.toContain(upload)
    const id = /a=p,i=(\d+),p=1,[^;]*q=1;/u.exec(frame)?.[1]
    expect(id).toBeDefined()
    // Simulate iTerm evicting the sheet. Duplicate replies must not loop.
    const missing = '\x1b_Gi=' + id + ',p=1;ENOENT:Image not found\x1b\\'
    terminal.type(missing + missing)
    await expect.poll(() => restored().includes(upload)).toBe(true)
    await expect
      .poll(() => restored().split(upload).at(-1)!.includes('\x1b_Ga=p,'))
      .toBe(true)
    expect(restored().split(upload)).toHaveLength(2)
    terminal.resize(24, 36)
    // The old wide frame also contains the command. Wait for its stacked row.
    await terminal.waitFor('Run scans and vie')
    expect(terminal.screen.getText()).toContain('▼ socket scan')
    expect(terminal.screen.getLines()).toContain('╭─ Help ' + '─'.repeat(16))
    terminal.resize(136, 36)
    await expect.poll(column).toBe(before - 24)
    await quitTerminal(terminal)
  },
  15_000,
)

it('reflows open flag descriptions and leaders when the terminal resizes', async () => {
  const terminal = await openInteractiveHelp(45)
  terminal.resize(82, 45)
  terminal.press('ArrowDown')
  terminal.press('ArrowRight')
  terminal.press('Enter')
  const flag = '--dynamic-sbom-inference-continue-on-resolution-errors'
  const description = 'Skip failed and blocked build roots'
  await terminal.waitFor(flag)
  await terminal.waitFor(description)
  await terminal.waitForStable(150)
  const longFlagIsInline = () => {
    const label = terminal.findText(flag)
    const text = terminal.findText(description)
    return label && text ? label.row === text.row : undefined
  }
  const shortDescriptionColumn = () =>
    terminal.findText('Override parent ranges')?.col ?? 0
  expect(longFlagIsInline()).toBe(false)
  const narrowColumn = shortDescriptionColumn()
  expect(narrowColumn).toBeGreaterThan(0)
  const starts = terminal.findText('Fix all local findings.')!
  const ends = terminal.findText('--id.')!
  expect(ends.row).toBeGreaterThan(starts.row)
  expect(
    terminal.screen.getText().split('\n')[ends.row]!.slice(narrowColumn),
  ).toMatch(/^\S/u)
  terminal.resize(140, 45)
  await expect.poll(longFlagIsInline).toBe(true)
  expect(
    terminal.findText('Fix all local findings. Conflicts with --id.'),
  ).toBeTruthy()
  expect(shortDescriptionColumn()).toBeGreaterThan(narrowColumn)
  expect(terminal.findText(description)!.col).toBe(shortDescriptionColumn())
  const label = terminal.findText(flag)!
  const text = terminal.findText(description)!
  expect(terminal.cell(label.row, text.col - 2).char).toBe('·')
  terminal.resize(82, 45)
  await expect.poll(longFlagIsInline).toBe(false)
  await expect.poll(shortDescriptionColumn).toBe(narrowColumn)
  await quitTerminal(terminal)
}, 15_000)

it('highlights only the last help shortcut and restores mint after half a second', async () => {
  const terminal = await openInteractiveHelp()
  const arrows = terminal.findText('↑↓')!
  const pages = terminal.findText(scrollShortcut)!
  const arrow = (offset: number) =>
    terminal.cell(arrows.row, arrows.col + offset).fg
  const page = (offset: number) =>
    terminal.cell(pages.row, pages.col + offset).fg
  const mint = { r: 146, g: 219, b: 210 }
  const purple = { r: 227, g: 193, b: 255 }
  const blue = { r: 127, g: 180, b: 223 }
  terminal.press('ArrowDown')
  await expect.poll(() => arrow(1)).toMatchObject(purple)
  expect(arrow(0)).toMatchObject(mint)
  terminal.press('ArrowUp')
  await expect.poll(() => arrow(0)).toMatchObject(purple)
  expect(arrow(1)).toMatchObject(mint)
  terminal.type('\x1b[?997;2n')
  await expect.poll(() => arrow(0)).toMatchObject(blue)
  const down = process.platform === 'darwin' ? 4 : 5
  const up = process.platform === 'darwin' ? 3 : 0
  terminal.press('PageDown')
  await expect.poll(() => page(down)).toMatchObject(blue)
  expect(page(scrollShortcut.length - 1)).toMatchObject(blue)
  expect(page(up)).toMatchObject(mint)
  expect(arrow(0)).toMatchObject(mint)
  terminal.press('PageUp')
  await expect.poll(() => page(up)).toMatchObject(blue)
  expect(page(down)).toMatchObject(mint)
  await expect.poll(() => page(up), { timeout: 3000 }).toMatchObject(mint)
  const commandArrows = terminal.findText('⇄')!
  const commandColor = (offset: number) =>
    terminal.cell(commandArrows.row, commandArrows.col + offset).fg
  const returnKey = terminal.findText('↵ Details')!
  terminal.press('ArrowRight')
  await expect.poll(() => commandColor(0)).toMatchObject(blue)
  terminal.press('Enter')
  await expect
    .poll(() => terminal.cell(returnKey.row, returnKey.col).fg)
    .toMatchObject(blue)
  expect(commandColor(0)).toMatchObject(mint)
  terminal.press('ArrowLeft')
  await expect.poll(() => commandColor(0)).toMatchObject(blue)
  await quitTerminal(terminal)
})

it('keeps exactly one help category open during mouse and keyboard navigation', async () => {
  const terminal = await openInteractiveHelp()
  const active = terminal.findText('Scan project')!
  await checkHelpHover(terminal)
  const selectedColor = () => terminal.cell(active.row, active.col).bg
  const shortcut = terminal.findText(scrollShortcut)!
  const shortcutColor = () => terminal.cell(shortcut.row, shortcut.col).fg
  const mint = { r: 146, g: 219, b: 210 }
  expect(shortcutColor()).toMatchObject(mint)
  // Use the explicit scheme report on ConPTY, which may consume OSC 11.
  // Also exercise background inference on PTYs that pass the reply through.
  const expectLightTheme = async (report: string) => {
    terminal.type(report)
    await expect.poll(selectedColor).toMatchObject({ r: 35, g: 46, b: 57 })
    expect(terminal.cell(active.row, active.col).fg).toMatchObject({
      r: 127,
      g: 180,
      b: 223,
    })
    expect(shortcutColor()).toMatchObject(mint)
  }
  const lightReport = '\x1b[?997;2n'
  await expectLightTheme(
    process.platform === 'win32'
      ? lightReport
      : '\x1b]11;rgb:ffff/ffff/ffff\x1b\\',
  )
  terminal.type('\x1b[?997;1n')
  await expect.poll(selectedColor).toMatchObject({ r: 41, g: 32, b: 46 })
  expect(shortcutColor()).toMatchObject(mint)
  await expectLightTheme(lightReport)
  terminal.press('ArrowDown')
  await terminal.waitFor('│ ▼ Fix vulns')
  await terminal.waitFor('socket patch')
  expect(terminal.screen.getText()).not.toContain('socket ci')
  terminal.press('ArrowDown')
  await terminal.waitFor('│ ▼ Optimize deps')
  await terminal.waitFor('socket optimize')
  // Fix vulns moved under the stationary pointer as the accordion reflowed.
  const previous = terminal.findText('Fix vulns')!
  expect(terminal.cell(previous.row, previous.col).bg).toMatchObject(
    helpBackground,
  )
  expect(terminal.screen.getText()).not.toContain('socket patch')
  terminal.press('ArrowUp')
  await terminal.waitFor('socket patch')
  expect(terminal.screen.getText()).not.toContain('socket optimize')
  terminal.press('ArrowDown')
  await terminal.waitFor('socket optimize')
  terminal.press('Enter')
  await terminal.waitForStable(150)
  expect(terminal.screen.getText()).toContain('│ ▼ Optimize deps')
  expect(terminal.screen.getText()).toContain('socket optimize')
  const heading = terminal.findText('Optimize deps')!
  const background = terminal.cell(heading.row, heading.col).bg
  terminal.mouseDown(heading.col, heading.row)
  await terminal.waitFor('socket optimize')
  terminal.mouseMove(heading.col + 7, heading.row + 1)
  terminal.mouseUp(heading.col + 7, heading.row + 1)
  await terminal.waitForStable(150)
  const body = terminal.findText('socket optimize')!
  expect(terminal.cell(heading.row, heading.col + 1).bg).toEqual(background)
  expect(terminal.cell(body.row, body.col).bg).not.toEqual(background)
  await quitTerminal(terminal)
})

it('prints the full list of commands when help is piped', async () => {
  const env = {
    ...process.env,
    ...openTuiTerminalEnv,
    SOCKET_CLI_NO_API_TOKEN: '1',
  }
  Reflect.deleteProperty(env, 'CI')
  const { stdout } = await promisify(execFile)(binary, ['--help'], {
    env,
    timeout: 10_000,
  })
  expect(stdout).toContain('Scan project')
  expect(stdout).toContain('socket ci')
  expect(stdout).toContain('socket sfw')
  const sections = stdout.split(/\r?\n\r?\n/u)
  const firewall = sections.find(section =>
    section.startsWith('  Socket Firewall'),
  )
  const deprecated = sections.find(section =>
    section.startsWith('  Deprecated'),
  )
  for (const command of ['npm', 'npx', 'pnpm', 'yarn']) {
    expect(firewall).toContain(`socket ${command} `)
    expect(deprecated).not.toContain(`socket ${command} `)
  }
  for (const command of ['wrapper', 'raw-npm', 'raw-npx']) {
    expect(deprecated).toContain(`socket ${command} `)
  }
  expect(stdout).not.toContain('SOCKET_CLI_GITHUB_TOKEN')
  expect(stdout).not.toContain('↑↓ Move')
})

it.skipIf(process.platform === 'win32')(
  'completes native commands with Tab in a clean Bash shell',
  async () => {
    const { cwd, terminal } = await createNativeTerminalFixture(
      24,
      process.env,
      120,
      // Bash can end a directory completion with just a slash. The snapshot
      // normalizer buffers it while waiting for a possible fixture path.
      { normalize: false },
    )
    const bashrc = path.join(cwd, '.bashrc')
    const profile = 'PS1="ready> "\n'
    const userDir = path.join(cwd, 'bash-completion')
    const socketDropIn = path.join(userDir, 'completions', 'socket')
    const aliasDropIn = path.join(userDir, 'completions', 'sd')
    const env = {
      ...process.env,
      BASH_COMPLETION_USER_DIR: userDir,
      HOME: cwd,
      XDG_DATA_HOME: cwd,
      XDG_CONFIG_HOME: cwd,
      SOCKET_CLI_CONFIG: '{}',
      SOCKET_CLI_NO_API_TOKEN: '1',
      NO_UPDATE_NOTIFIER: '1',
    }
    const run = (action: string, ...args: string[]) =>
      promisify(execFile)(binary, [action, 'completion', ...args], { cwd, env })
    await writeFile(bashrc, profile)
    const socketInstall = await run('install')
    const installed = await readFile(socketDropIn, 'utf8')
    await run('install')
    expect(await readFile(socketDropIn, 'utf8')).toBe(installed)
    await expect(run('install', 'bad;name')).rejects.toThrow()
    const aliasInstall = await run('install', 'sd')
    expect(await readFile(bashrc, 'utf8')).toBe(profile)

    // Use the commands printed for immediate registration in a clean Bash shell.
    const rc = path.join(cwd, 'completion-test.bashrc')
    const loadCommands = [socketInstall, aliasInstall].map(({ stdout }) =>
      stdout.trimEnd().split('\n').at(-1),
    )
    await writeFile(rc, profile + loadCommands.join('\n') + '\n')
    await mkdir(path.join(cwd, 'example-project'))
    await writeFile(path.join(cwd, 'example.txt'), '')
    await writeFile(path.join(cwd, 'defaults.toml'), '')
    await writeFile(path.join(cwd, 'defaults.txt'), '')
    const bash = process.platform === 'darwin' ? '/bin/bash' : 'bash'
    await terminal.spawn([bash, '--noprofile', '--rcfile', rc, '-i'], {
      cwd,
      env: { HOME: cwd, INPUTRC: '/dev/null', TERM: 'xterm-256color' },
    })
    await terminal.waitFor('ready>')
    for (const [partial, completed] of [
      ['socket sf', 'socket sfw'],
      ['socket sfw of', 'socket sfw off'],
      ['socket -n scan set', 'socket -n scan setup'],
      ['socket scan setup --fr', 'socket scan setup --from-python'],
      ['socket --no-i', 'socket --no-interactive'],
      ['socket --header co', 'socket --header compact'],
      ['socket --header=co', 'socket --header=compact'],
      [
        'socket scan create --cwd exa',
        'socket scan create --cwd example-project/',
      ],
      [
        'socket scan create --cwd=exa',
        'socket scan create --cwd=example-project/',
      ],
      [
        'socket scan setup --from-python def',
        'socket scan setup --from-python defaults.toml',
      ],
      ['socket scan create example.t', 'socket scan create example.txt'],
      ['sd org policy sec', 'sd org policy security'],
    ] as const) {
      terminal.type(partial)
      terminal.press('Tab')
      // Each Tab must finish before we clear the same prompt.
      // eslint-disable-next-line no-await-in-loop
      await terminal.waitFor(completed, 3000)
      if (completed.endsWith('/')) {
        terminal.type('src')
        // eslint-disable-next-line no-await-in-loop
        await terminal.waitFor(completed + 'src', 3000)
      }
      terminal.type('\x15')
    }
    await run('uninstall', 'sd')
    await expect(readFile(aliasDropIn)).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(await readFile(socketDropIn, 'utf8')).toBe(installed)
    await run('uninstall')
    await expect(readFile(socketDropIn)).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(await readFile(bashrc, 'utf8')).toBe(profile)
  },
  30000,
)
