import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { expect, it, vi } from 'vitest'

import { createNativeTerminalFixture } from '../../../../scripts/test/native/harness.mts'
import { REDACTED } from '../../../../src/constants/redaction.mts'
import { headerRows } from '../../../../src/utils/terminal/header/art.mts'
import sprites from '../../../../src/utils/terminal/header/sprites.generated.json' with {
  type: 'json',
}
import { createTuiApiFixture } from '../../../lib/native/tui-api.mts'
import { openTuiTerminalEnv } from '../../../lib/termless/opentui-env.mts'
import { describeTuiSnapshots } from '../../../lib/termless/tui-snapshots.mts'

const binary = process.env['SOCKET_CLI_NATIVE_TEST_BINARY']
if (!binary) {
  throw new Error('Use pnpm test:sea to run native CLI tests')
}

describeTuiSnapshots('sea', [binary], rows =>
  createNativeTerminalFixture(rows, process.env, 120),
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
    `CLI: ${REDACTED} | cmd: socket config | org: (not set) | token: (disabled)`,
  )
})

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
    const topRow = headerRows[0]
    const header = terminal.findText(topRow)
    expect(header).toBeTruthy()
    const { col, row } = header!
    const readColor = (column: number) => {
      const color = terminal.cell(row, column).fg
      return color ? `${color.r},${color.g},${color.b}` : undefined
    }
    const groups = Array.from(topRow.matchAll(/\S+/gu), match =>
      Array.from(match[0], (_, offset) => {
        const column = col + match.index + offset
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
          if (!terminal.screen.getText().includes(topRow)) {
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
    terminal.press('q')
    await expect
      .poll(() => terminal.exitInfo, { timeout: 10_000 })
      .toBe('exit=0')
  } finally {
    release()
    await api.close()
  }
}, 30_000)

it.skipIf(process.platform !== 'darwin')(
  'shows help while OpenTUI animates the graphic logo',
  async () => {
    const { cwd, terminal } = await createNativeTerminalFixture(
      30,
      process.env,
      160,
    )
    try {
      for (const key of ['CI', 'NO_COLOR', 'NO_MOTION', 'TMUX', 'STY']) {
        vi.stubEnv(key, undefined)
      }
      await terminal.spawn([binary, '--help'], {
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
        },
      })
    } finally {
      vi.unstubAllEnvs()
    }
    await terminal.waitFor('▾ Scan project', 10_000)
    const unsetOrg = terminal.findText('org: (not set)')
    expect(unsetOrg).toBeTruthy()
    expect(terminal.cell(unsetOrg!.row, unsetOrg!.col).fg).toMatchObject({
      r: 229,
      g: 192,
      b: 123,
    })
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
    terminal.press('q')
    await expect
      .poll(() => terminal.exitInfo, { timeout: 10_000 })
      .toBe('exit=0')
    const output = terminal.output.getText()
    const helpAt = output.indexOf('Scan project')
    expect(helpAt).toBeGreaterThan(-1)
    const graphicCommands = output
      .slice(helpAt)
      .split('\x1b_G')
      .filter(command => /^a=[Ttp],/u.test(command))
    expect(graphicCommands.length).toBeGreaterThan(2)
    // iTerm2 needs the resting PNG in scrollback after the live view closes.
    const uploads = output.slice(helpAt).split('\x1b_Ga=T,')
    expect(uploads.length).toBeGreaterThan(1)
    const chunks = uploads.at(-1)!.split('\x1b_G')
    let png = ''
    for (const chunk of chunks) {
      const [command] = chunk.split('\x1b\\', 1)
      const [params, data] = command!.split(';')
      png += data
      if (params!.split(',').includes('m=0')) {
        break
      }
    }
    expect(png === sprites.dots).toBe(true)
    expect(output).not.toContain(headerRows[0])
  },
  15_000,
)

it('browses help categories and expands and collapses them', async () => {
  const { cwd, terminal } = await createNativeTerminalFixture(
    18,
    process.env,
    100,
  )
  try {
    vi.stubEnv('CI', undefined)
    await terminal.spawn([binary, '--help'], {
      cwd,
      env: { ...openTuiTerminalEnv, SOCKET_CLI_NO_API_TOKEN: '1' },
    })
  } finally {
    vi.unstubAllEnvs()
  }
  await terminal.waitFor('socket patch', 10_000)
  for (const command of ['socket ci', 'socket fix', 'socket patch']) {
    expect(terminal.screen.getText()).toContain(command)
  }
  terminal.press('Enter')
  await terminal.waitFor('› ▸ Scan project')
  expect(terminal.screen.getText()).not.toContain('socket ci')
  expect(terminal.screen.getText()).toContain('socket patch')
  terminal.press('ArrowDown')
  await terminal.waitFor('› ▾ Fix vulns')
  terminal.press('ArrowDown')
  await terminal.waitFor('› ▸ Optimize deps')
  terminal.press('ArrowRight')
  await terminal.waitFor('socket optimize')
  terminal.press('q')
  await expect.poll(() => terminal.exitInfo, { timeout: 5000 }).toBe('exit=0')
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
  const deprecated = stdout.slice(stdout.lastIndexOf('\n  Deprecated\n'))
  for (const command of ['npm', 'npx', 'wrapper', 'raw-npm', 'raw-npx']) {
    expect(deprecated).toContain(`socket ${command} `)
  }
  expect(stdout).not.toContain('SOCKET_CLI_GITHUB_TOKEN')
  expect(stdout).not.toContain('Expand/collapse')
})
