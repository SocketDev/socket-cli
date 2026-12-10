import { expect, it, vi } from 'vitest'

import { createNativeTerminalFixture } from '../../../../scripts/test/native/harness.mts'
import { REDACTED } from '../../../../src/constants/redaction.mts'
import { headerRows } from '../../../../src/utils/terminal/header/art.mts'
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
