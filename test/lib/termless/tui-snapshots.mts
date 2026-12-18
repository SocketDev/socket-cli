import { copyFile, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { openTuiTerminalEnv } from './opentui-env.mts'
import { terminalSnapshotPaths } from '../../../scripts/paths/terminal-tests.mts'
import {
  captureCheckpoint,
  createRecording,
  expectTerminalAnimation,
} from '../../../scripts/test/termless/animation.mts'
import { createTuiApiFixture } from '../native/tui-api.mts'

import type { TestTerminal } from '@termless/core'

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

export function describeTuiSnapshots(
  variant: 'npm' | 'sea',
  command: string[],
  createFixture: (
    rows: number,
  ) => Promise<{ cwd: string; terminal: TestTerminal }>,
): void {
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
        const env: NodeJS.ProcessEnv = {
          CI: variant === 'sea' ? '' : '1',
          ...(variant === 'sea' ? openTuiTerminalEnv : {}),
          // Connect directly to the loopback fixture even under a CI proxy.
          HTTP_PROXY: '',
          http_proxy: '',
          HTTPS_PROXY: '',
          https_proxy: '',
          LC_ALL: 'C',
          NODE_EXTRA_CA_CERTS: api.caFile,
          NO_COLOR: '',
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
            ...(variant === 'sea' ? ['--header=compact'] : []),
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
          ? [title, flow === 'analytics' ? 'Critical alerts' : visible[1]!]
          : visible) {
          // eslint-disable-next-line no-await-in-loop -- Report the first missing screen element.
          await waitFor(terminal, text)
        }
        if (variant === 'sea') {
          // Pin the terminal's theme even if the host OS uses light mode.
          terminal.type('\x1b[?997;1n')
        }
        await terminal.waitForStable(250, 10_000)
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
          const col = lines[row]!.indexOf(commandLabel)
          terminal.click(col, row)
          await terminal.waitForStable(100)
          expect(terminal.clipboardWrites).toEqual([])
          terminal.click(col, row, { ctrl: true })
          await waitFor(terminal, 'copied')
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
              ? 'Low blocked'
              : 'Total low alerts prevented from the main branch'
          for (const title of variant === 'sea'
            ? [
                'Critical alerts',
                'High alerts',
                'Main branch alerts',
                'Critical added',
                'High added',
                'Critical blocked',
                'High blocked',
                'Medium blocked',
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
            expect(fullView).toMatch(/Malware +━+ +70 +Vulnerabilities +━+ +49/)
            expect(fullView).toMatch(/Jan 1\s+Jan 4\s+Jan 7/)
            expect(fullView).toMatch(/Critical alerts[^\n]+High alerts/)
            expect(fullView).toMatch(/[\u2801-\u28ff]/u)
            expect(fullView).toContain('●')
            expect(fullView).toMatch(/34 ┤[^\n]+34 ┤/)
            expect(fullView).toContain('+/- Zoom   ● Sample')
            expect(fullView).toContain('q/esc Quit')
            terminal.type('++')
            await expect
              .poll(() => terminal.screen.getText())
              .toMatch(/14 ┤[^\n]+34 ┤/u)
            await terminal.waitForStable(550, 10_000)
            screens.push(await captureCheckpoint(terminal, 'zoomed-in'))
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
            await waitFor(terminal, '(press A to expand)')
            terminal.press('A')
            await waitFor(terminal, 'unmaintained')
            await waitFor(terminal, '(press A to collapse)')
            terminal.press('a')
            await waitFor(terminal, '(press A to expand)')
            expect(terminal.screen.getText()).not.toContain('unmaintained')
            terminal.resize(72, terminalRows)
            await terminal.waitForStable(250, 10_000)
            const narrowView = terminal.screen.getText()
            expect(narrowView).toContain('Critical alerts')
            expect(narrowView).not.toMatch(/Critical alerts[^\n]+High alerts/)
            expect(narrowView).not.toContain(lastSeries)
            for (let step = 0; step < 65; step += 1) {
              terminal.press('ArrowDown')
            }
            await waitFor(terminal, lastSeries)
          }
        }
        if (variant === 'sea') {
          await waitFor(terminal, 'csv ↗')
          terminal.type(':save ' + flow + '.csv')
          await waitFor(terminal, ':save ' + flow + '.csv')
          terminal.press('Enter')
          await waitFor(terminal, 'Saved ')
          const csv = await readFile(path.join(cwd, flow + '.csv'), 'utf8')
          expect(csv).toContain(
            flow === 'analytics'
              ? '"total_critical_alerts"'
              : flow === 'audit-log'
                ? 'fixture@example.invalid'
                : 'tui-fixture-package',
          )
        }
        if (variant === 'sea' && flow !== 'analytics') {
          terminal.press('Enter')
          await waitFor(terminal, 'esc Back')
          expect(terminal.screen.getText()).toContain(visible[1])
          expect(terminal.screen.getText()).toContain('csv ↗')
          terminal.press('Escape')
          await waitFor(terminal, 'Open details')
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
