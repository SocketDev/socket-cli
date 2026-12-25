import {
  copyFile,
  mkdir,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { openTuiTerminalEnv } from './opentui-env.mts'
import { createPreviewBrowser } from './preview-browser.mts'
import { terminalSnapshotPaths } from '../../../scripts/paths/terminal-tests.mts'
import {
  captureCheckpoint,
  createRecording,
  expectTerminalAnimation,
} from '../../../scripts/test/termless/animation.mts'
import { createTuiApiFixture } from '../native/tui-api.mts'

import type { TestTerminal } from '@termless/core'

export const openTerminalPage = createPreviewBrowser()
const terminalRows = 34
const analyticsRows = 52
const analyticsRoute = '/analytics/org/7'

const cases = [
  {
    flow: 'analytics',
    args: ['analytics', 'org', '7'],
    checkpoint: 'charts',
    visible: ['Top 5 alert types', 'Total critical alerts'],
  },
  {
    flow: 'audit-log',
    args: ['audit-log', '--org', 'fixture-org'],
    checkpoint: 'table',
    visible: ['Audit Logs for fixture-org', 'fixture@example.invalid'],
  },
  {
    flow: 'threat-feed',
    args: ['threat-feed', '--org', 'fixture-org', '--filter', 'mal'],
    checkpoint: 'table',
    visible: ['Threat feed', 'tui-fixture-package'],
  },
]

// Keep real desktop dialogs out of headless terminal tests.
export const headlessSession = { SSH_CONNECTION: 'fixture' }

export function describeTuiSnapshots(
  variant: 'npm' | 'sea',
  command: string[],
  createFixture: (
    rows: number,
  ) => Promise<{ cwd: string; terminal: TestTerminal }>,
): void {
  // macOS has Chrome. Every platform runs the real build and checks the file.
  async function openPreview(flow: 'login' | 'setup', terminal: TestTerminal) {
    if (process.platform === 'darwin') {
      const { openPromptPreview } = await import('./prompt-preview.mts')
      return await openPromptPreview(variant, flow, terminal, openTerminalPage)
    }
    return undefined
  }

  it.each(['create', 'github'] as const)(
    'saves the scan %s defaults shown in the preview',
    async target => {
      const { cwd, terminal } = await createFixture(terminalRows)
      const home = await realpath(cwd)
      const file = path.join(cwd, 'socket.json')
      const local = { repo: 'demo-app', workspace: 'acme-corp', branch: 'main' }
      const create = target === 'create'
      const org = 'acme-labs'
      if (create) {
        await writeFile(
          file,
          JSON.stringify({ defaults: { scan: { create: local } } }),
        )
      }
      const native = variant === 'sea'
      await terminal.spawn(
        [
          ...command,
          'scan',
          'setup',
          '--config',
          '{}',
          ...(native ? ['--header=compact'] : []),
        ],
        {
          cwd,
          env: {
            ...openTuiTerminalEnv,
            ...headlessSession,
            HOME: home,
            USERPROFILE: home,
            XDG_DATA_HOME: home,
            LOCALAPPDATA: home,
            NO_MOTION: '1',
            NO_UPDATE_NOTIFIER: '1',
            VITEST: '',
            CI: '',
            NO_COLOR: '',
            SOCKET_CLI_API_TOKEN: '',
            GITHUB_API_URL: 'https://api.github.com',
          },
        },
      )
      async function wait(question: string) {
        await expect
          .poll(() => terminal.screen.getText(), {
            timeout: 15_000,
            interval: 25,
          })
          .toContain(question)
      }
      await wait(native ? 'Which command do you want' : 'Which scan command')
      if (native) {
        terminal.type('\x1b[?997;1n')
        await terminal.waitForStable(150)
      }
      const preview = await openPreview('setup', terminal)
      const page = preview?.page
      async function advance(question: string) {
        terminal.press('Enter')
        await page?.keyboard.press('Enter')
        await wait(question)
      }
      if (!create) {
        terminal.press('ArrowDown')
        await page?.keyboard.press('ArrowDown')
        await terminal.waitForStable(150)
      }
      await preview?.compareChoice()
      if (create) {
        await advance('(--repo)')
        await advance('(--workspace)')
        await advance('(--branch)')
        await advance('(--auto-manifest)')
      } else {
        await advance('(--all)')
      }
      // Both CLIs start on "leave default". The v2 preview groups it with "no".
      terminal.press('ArrowUp')
      await page?.keyboard.press(native ? 'ArrowDown' : 'ArrowUp')
      await terminal.waitForStable(150)
      if (create) {
        await advance('(--report)')
      } else {
        await advance('(--github-api-url)')
        await advance('(--org-github)')
        if (native) {
          await wait('Enter Submit')
          // Paste one complete value. ConPTY can split a run of key events
          // across repaints. Check both the visible text and the saved config.
          terminal.type('\x1b[200~' + org + '\x1b[201~')
        } else {
          terminal.type(org)
        }
        await wait(org)
        await page?.getByRole('textbox').fill(org)
      }
      await advance('Do you want to write')
      const expected = {
        defaults: {
          scan: {
            [target]: create
              ? { ...local, autoManifest: true }
              : { all: true, orgGithub: org },
          },
        },
      }
      const shown =
        page &&
        JSON.parse((await page.locator('#setup-defaults').textContent())!)
      terminal.press('Enter')
      await expect
        .poll(() => terminal.exitInfo, { timeout: 15_000 })
        .toBe('exit=0')
      const saved = JSON.parse(await readFile(file, 'utf8'))
      // A new file also has a version and a banner outside the defaults.
      expect(saved.defaults).toEqual(expected.defaults)
      if (page) {
        expect({ defaults: saved.defaults }).toEqual(shown)
      }
    },
    60_000,
  )

  it(`shows the ${variant} login access choices before opening a browser`, async () => {
    const { cwd, terminal } = await createFixture(30)
    const home = await realpath(cwd)
    vi.stubEnv('CI', undefined)
    vi.stubEnv('NO_COLOR', undefined)
    try {
      await terminal.spawn(
        [...command, 'login', ...(variant === 'sea' ? ['--header=full'] : [])],
        {
          cwd,
          env: {
            ...openTuiTerminalEnv,
            ...headlessSession,
            HOME: home,
            USERPROFILE: home,
            LOCALAPPDATA: home,
            XDG_DATA_HOME: home,
            NO_MOTION: '1',
            NO_UPDATE_NOTIFIER: '1',
            VITEST: '',
            SOCKET_CLI_CONFIG: '',
            SOCKET_CLI_API_TOKEN: '',
            SOCKET_CLI_API_BASE_URL: '',
          },
        },
      )
    } finally {
      vi.unstubAllEnvs()
    }
    await terminal.waitFor('Access level?', 10_000)
    if (variant === 'sea') {
      terminal.type('\x1b[?997;1n')
    }
    await terminal.waitForStable(200)
    const preview = await openPreview('login', terminal)
    await preview?.compareChoice()
    // Omit the host-specific header and platform key labels.
    const firstRow = terminal.screen
      .getText()
      .split('\n')
      .findIndex(row => row.includes('Access level?'))
    expect(firstRow).toBeGreaterThanOrEqual(0)
    const region = { firstRow, rowCount: variant === 'sea' ? 15 : 5 }
    const read = await captureCheckpoint(terminal, 'read', region)
    expect(terminal.screen.getText()).toContain('socket package score')
    terminal.press('ArrowDown')
    await preview?.page.keyboard.press('ArrowDown')
    await terminal.waitFor('socket scan create')
    await terminal.waitForStable(200)
    await preview?.compareChoice()
    const scan = await captureCheckpoint(terminal, 'scan', region)
    expect(scan.svg).not.toBe(read.svg)
    terminal.type(variant === 'sea' ? 'q' : '\x03')
    await expect
      .poll(() => terminal.exitInfo, { timeout: 10_000 })
      .toBe('exit=0')
    expect(terminal.output.getText()).not.toContain('https://api.socket.dev/')
    await expectTerminalAnimation(createRecording([read, scan]), {
      flow: 'login-access',
      ...terminalSnapshotPaths(),
      expectedSequence: ['read', 'scan'],
    })
  }, 30_000)

  describe(`${variant} terminal dashboards`, () => {
    let api: Awaited<ReturnType<typeof createTuiApiFixture>>

    beforeAll(async () => {
      api = await createTuiApiFixture()
    }, 60_000) // Generating the fixture certificate can take longer on Windows.
    afterAll(async () => {
      await api?.close()
    })

    async function waitFor(
      terminal: TestTerminal,
      text: string,
    ): Promise<void> {
      try {
        await terminal.waitFor(text, 30_000)
      } catch (error) {
        throw new Error(
          `${String(error)}\nTerminal screen:\n${terminal.screen.getText()}\n` +
            `Terminal scrollback:\n${terminal.scrollback.getText()}\n` +
            `Terminal output:\n${terminal.output.getText()}\n` +
            `Terminal exit: ${terminal.exitInfo ?? 'still running'}\n` +
            `API requests: ${JSON.stringify(api.requests)}`,
        )
      }
    }

    it.each(cases)(
      'renders $flow from a local API fixture',
      async testCase => {
        const { args, checkpoint, flow, visible } = testCase
        const { cwd, terminal } = await createFixture(
          flow === 'analytics' ? analyticsRows : terminalRows,
        )
        const requestStart = api.requests.length
        const fixtureHome = variant === 'sea' ? await realpath(cwd) : undefined
        const env: NodeJS.ProcessEnv = {
          CI: variant === 'sea' ? '' : '1',
          ...(fixtureHome
            ? {
                ...openTuiTerminalEnv,
                HOME: fixtureHome,
                USERPROFILE: fixtureHome,
                ...headlessSession,
              }
            : {}),
          // Connect directly to the loopback fixture even under a CI proxy.
          HTTP_PROXY: '',
          http_proxy: '',
          HTTPS_PROXY: '',
          https_proxy: '',
          LC_ALL: 'C',
          NODE_EXTRA_CA_CERTS: api.caFile,
          NO_COLOR: '',
          NO_MOTION: '1',
          NO_UPDATE_NOTIFIER: '1',
          SOCKET_CLI_API_BASE_URL: api.baseUrl,
          SOCKET_CLI_API_PROXY: '',
          SOCKET_SECURITY_API_PROXY: '',
          SOCKET_CLI_API_TOKEN: 'sktsec_local-fixture-token',
          SOCKET_CLI_CONFIG: '{}',
          TERM: 'xterm-256color',
          TZ: 'UTC',
          VITEST: '',
        }
        if (variant === 'npm') {
          // Give Blessed the same bundled terminfo on every CI host.
          const terminfo = path.join(cwd, 'terminfo')
          await mkdir(path.join(terminfo, 'x'), { recursive: true })
          await copyFile(
            path.resolve('external/blessed/usr/xterm-256color'),
            path.join(terminfo, 'x', 'xterm-256color'),
          )
          env['TERMINFO'] = terminfo
        }
        await terminal.spawn(
          [
            ...command,
            ...args,
            ...(variant === 'sea' ? ['--header=full'] : []),
          ],
          { cwd, env },
        )
        const titles = {
          analytics: 'Socket Analytics',
          'audit-log': 'Socket Audit Log',
          'threat-feed': 'Socket Threat Feed',
        } as const
        const title = titles[flow as keyof typeof titles]
        for (const text of variant === 'sea'
          ? [title, flow === 'analytics' ? 'Current alerts' : visible[1]!]
          : visible) {
          // eslint-disable-next-line no-await-in-loop -- Report the first missing screen element.
          await waitFor(terminal, text)
        }
        if (variant === 'sea') {
          // Pin the terminal's theme even if the host OS uses light mode.
          terminal.type('\x1b[?997;1n')
        }
        await terminal.waitForStable(250, 10_000)
        if (variant === 'sea') {
          const command = terminal.findText('socket ' + flow + ' · cwd: ~')
          expect(command).toBeTruthy()
          expect(terminal.findText('╭─ ' + title)!.row).toBeGreaterThan(
            command!.row,
          )
        }
        const preview =
          variant === 'sea' && process.platform === 'darwin'
            ? await import('./report-preview.mts').then(module =>
                module.compareDashboard(
                  terminal,
                  flow,
                  analyticsRows,
                  openTerminalPage,
                ),
              )
            : undefined
        const nativeAnalytics = flow === 'analytics' && variant === 'sea'
        const screens = [
          await captureCheckpoint(
            terminal,
            nativeAnalytics ? 'zoomed-out' : checkpoint,
          ),
        ]

        if (variant === 'sea' && flow === 'audit-log') {
          const commandLabel = 'socket audit-log'
          const lines = terminal.screen.getText().split('\n')
          const row = lines.findIndex(line => line.includes(commandLabel))
          expect(row).toBeGreaterThanOrEqual(0)
          // A Unicode logo block can use two UTF-16 units in one terminal cell.
          const col = Array.from(lines[row]!.split(commandLabel)[0]!).length
          terminal.click(col, row)
          await waitFor(terminal, 'Copied!')
          expect(terminal.clipboardWrites).toEqual([commandLabel])
          await waitFor(terminal, commandLabel)
        }

        if (flow === 'analytics') {
          expect(
            api.requests
              .slice(requestStart)
              .filter(route => route.startsWith('/analytics/')),
          ).toEqual([analyticsRoute])
          const fullView = terminal.screen.getText()
          const lastSeries =
            variant === 'sea'
              ? 'Low'
              : 'Total low alerts prevented from the main branch'
          for (const title of variant === 'sea'
            ? [
                'Current alerts',
                'Added to main branch',
                'Blocked on main branch',
                'Medium',
                lastSeries,
              ]
            : [
                'Total critical alerts',
                'Total high alerts',
                'Total critical alerts added to the main branch',
                'Total high alerts added to the main branch',
                'Total critical alerts prevented from the main branch',
                'Total high alerts prevented from the main branch',
                'Total medium alerts prevented from the main branch',
                lastSeries,
              ]) {
            expect(fullView).toContain(title)
          }

          if (variant === 'sea') {
            expect(fullView).toMatch(
              /▶ Top alert types +Malware +━+ +70 +Vulnerabilities +━+ +49/u,
            )
            expect(fullView).toMatch(/Jan 1\s+Jan 4\s+Jan 7/)
            expect(fullView).toMatch(/[\u2801-\u28ff]/u)
            expect(fullView).toContain('●')
            expect(fullView).toMatch(/34 ┤[^\n]+34 ┤/)
            expect(fullView.match(/Critical +\d+ +High +\d+/gu)).toHaveLength(3)
            expect(fullView).not.toContain('● Sample')
            expect(fullView).toContain('↑↓ Move   +/- Zoom   q/esc Quit')
            expect(fullView).toContain('q/esc Quit')
            terminal.type('++')
            await expect
              .poll(() => terminal.screen.getText())
              .toMatch(/14 ┤[^\n]+34 ┤/u)
            await terminal.waitForStable(550, 10_000)
            screens.push(await captureCheckpoint(terminal, 'zoomed-in'))
            await preview?.compareCharts('+')
            terminal.type('--')
            await expect
              .poll(() => terminal.screen.getText())
              .toMatch(/34 ┤[^\n]+34 ┤/u)
            terminal.type('=')
            await expect
              .poll(() => terminal.screen.getText())
              .toMatch(/14 ┤[^\n]+34 ┤/u)
            terminal.type('-')
            await expect
              .poll(() => terminal.screen.getText())
              .toMatch(/34 ┤[^\n]+34 ┤/u)
            const toggle = terminal.findText('▶ Top alert types')!
            terminal.click(toggle.col, toggle.row)
            await waitFor(terminal, 'unmaintained')
            expect(terminal.screen.getText()).toMatch(
              /▼ Top alert types +Malware/u,
            )
            await preview?.compareCharts('expand')
            terminal.click(toggle.col + 3, toggle.row)
            await waitFor(terminal, '▶ Top alert types')
            expect(terminal.screen.getText()).not.toContain('unmaintained')
            terminal.resize(72, terminalRows)
            await terminal.waitForStable(250, 10_000)
            const narrowView = terminal.screen.getText()
            expect(narrowView).toContain('Critical')
            expect(narrowView).not.toMatch(/Critical +\d+ +High +\d+/)
            expect(narrowView).not.toContain(lastSeries)
            for (let step = 0; step < 65; step += 1) {
              terminal.press('ArrowDown')
            }
            await waitFor(terminal, lastSeries)
          }
        }
        if (variant === 'sea') {
          await waitFor(terminal, 'csv 💾')
          const link = terminal.findText('csv 💾')!
          terminal.type(`\x1b[<35;${link.col + 1};${link.row + 1}M`)
          await waitFor(terminal, 'Click to save CSV')
          await expect
            .poll(() => terminal.cell(link.row, link.col).underline)
            .toBe('dotted')
          terminal.click(link.col, link.row)
          await waitFor(terminal, 'desktop session')
          await expect(
            readFile(path.join(cwd, flow + '.csv')),
          ).rejects.toMatchObject({ code: 'ENOENT' })
          if (preview) {
            const { saveFixtureCsv } = await import('./report-preview.mts')
            const csv = await saveFixtureCsv(
              flow,
              path.join(cwd, flow + '.csv'),
            )
            expect(csv).toBe(preview.csv)
            expect(csv).toContain(
              flow === 'analytics'
                ? '"total_critical_alerts"'
                : flow === 'audit-log'
                  ? 'fixture@example.invalid'
                  : 'tui-fixture-package',
            )
          }
        }
        if (variant === 'sea' && flow !== 'analytics') {
          terminal.press('Enter')
          await waitFor(terminal, 'esc Back')
          expect(terminal.screen.getText()).toContain(visible[1])
          expect(terminal.screen.getText()).toContain('csv 💾')
          terminal.press('Escape')
          await waitFor(terminal, '↑↓ Move   ↵ Details')
        }
        terminal.press('q')
        await expect
          .poll(() => terminal.exitInfo, { timeout: 10_000 })
          .toBe('exit=0')
        if (variant === 'sea') {
          const output = terminal.output.getText()
          const saved = output.indexOf('\x1b[22;0t')
          const set = output.indexOf('\x1b]0;' + title + '\x07')
          expect(saved).toBeGreaterThanOrEqual(0)
          expect(set).toBeGreaterThan(saved)
          expect(output.indexOf('\x1b[23;0t')).toBeGreaterThan(set)
        }
        await expectTerminalAnimation(createRecording(screens), {
          flow,
          expectedSequence: nativeAnalytics
            ? ['zoomed-out', 'zoomed-in']
            : [checkpoint],
          ...terminalSnapshotPaths(),
        })
      },
      60_000,
    )
  })
}
