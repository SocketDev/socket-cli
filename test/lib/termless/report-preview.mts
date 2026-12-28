/// <reference lib="dom" />
/* global getComputedStyle, requestAnimationFrame */
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, vi } from 'vitest'

import {
  cellFontSize,
  cellWidth,
  compareLegend,
  compareSection,
} from './preview-pixels.mts'
import { buildReportPreviews } from '../../../scripts/refresh/header/report-preview.mjs'
import { servePreviews } from '../../../scripts/test/preview-server.mts'
import { terminalScrollbar } from '../../../src/utils/terminal/help/palette.mts'
import {
  panelGutter,
  panelInset,
} from '../../../src/utils/terminal/help/resize.mts'
import {
  isThreatLinkOrPackage,
  reportLayout,
  reportPaneGap,
} from '../../../src/utils/terminal/report-layout.mts'
import { reportFixture } from '../native/tui-api.mts'

import type { OpenPage } from './preview-browser.mts'
import type { TestTerminal } from '@termless/core'
import type { Locator } from 'playwright'

async function openPreview(
  terminal: TestTerminal,
  html: string,
  openPage: OpenPage,
) {
  const page = await openPage({
    viewport: { width: 1800, height: 1080 },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(5000)
  const origin = await servePreviews(new Map([['/', html]]))
  await page.goto(origin)
  const command = await page.locator('.header-command b').innerText()
  const title = await page.locator('legend').innerText()
  const frame = terminal.findText('╭─ ' + title)
  expect(frame, title).toBeTruthy()
  expect(terminal.findText(command)?.row).toBeLessThan(frame!.row)
  const legend = await compareLegend(page, terminal)
  const keys = terminal.findText(legend.map(group => group.text).join('   '))
  const link = page.locator('#export')
  const label = await link.innerText()
  const csv = terminal.findText(label)!
  await compareInk(terminal, link, label)
  expect(keys?.row).toBe(csv.row)
  expect(keys!.col).toBeLessThan(csv.col)
  const native = await page.context().newPage()
  const flow = await page.locator('#view').getAttribute('data-report')
  const left = 1 + panelInset
  const firstRow = frame!.row + 1 + panelGutter.rows
  const footerRow = terminal.getRows().length - 2 - panelGutter.rows
  const bodyRows = footerRow - panelGutter.rows - firstRow
  const { sideWidth, tableWidth } = reportLayout(terminal.cols)
  const sideLeft = left + tableWidth + 1 + reportPaneGap

  // Use the real DOM at terminal cell metrics. Keep the browser's text,
  // grid, colors, selection and key layout independent of the PTY output.
  async function pixels(
    selector: string,
    state: string,
    columns: number,
    rows: number,
    x = left,
    y = firstRow,
  ) {
    const width = columns * cellWidth
    const lineHeight = 24
    const height = rows * lineHeight
    const clip = { x: 0, y: 0, width, height }
    await page.mouse.move(1799, 1079)
    // Compare the selected row at rest. Keyboard focus adds a browser ring.
    if (selector === '.report-table') {
      await page.locator('.report-options').blur()
    }
    await page.locator(selector).waitFor({ state: 'visible' })
    const style = await page.addStyleTag({
      content: `
      #console { overflow:visible }
      #console #view ${selector} {
        --report-text:${cellFontSize}px/${lineHeight}px Menlo;
        &, & * { letter-spacing:calc(${cellWidth}px - 1ch) }
        position:fixed; top:0!important; bottom:auto!important; left:0!important; z-index:30;
        width:${width}px; height:${height}px; font:var(--report-text);
        margin:0; padding:0; border:0; border-radius:0; overflow:hidden;
        background:var(--console-bg);
        & pre { font:var(--report-text) }
        & .report-heading { margin-bottom:0 }
        /* Round fractional Menlo advances to the closest whole pixel at the clip edge. */
        & #report-detail .report-detail-line { width:calc(100% + 0.5px) }
        & .report-grid { padding-block:0; border-bottom:0; border-radius:0 }
        & .report-grid span { overflow:visible }
        /* Compare header text at terminal cell positions, without browser controls. */
        & .report-column { display:block }
        & .report-sort { display:contents }
        & .report-resize { display:none }
        & .terminal-scroll { overflow:visible; padding:0 }
        & #list { line-height:${lineHeight}px }
        /* A terminal can't center one cell between two columns. */
        & [data-status] { justify-content:flex-start }
      }
    `,
    })
    async function capture(theme: 'dark' | 'light') {
      // The grid fits its columns after the terminal-sized section is mounted.
      await page.evaluate(
        () =>
          new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
      const expected = await page.screenshot({ clip })
      await compareSection(
        [flow, theme, state].join('-'),
        native,
        terminal,
        { left: x, firstRow: y, columns, rows, lineHeight },
        expected,
        height,
      )
    }
    async function switchTheme(theme: 'dark' | 'light') {
      terminal.type(theme === 'light' ? '\x1b[?997;2n' : '\x1b[?997;1n')
      await page.emulateMedia({ colorScheme: theme })
      await Promise.all([
        page.locator('html[data-theme="' + theme + '"]').waitFor(),
        terminal.waitForStable(100),
      ])
    }
    try {
      await capture('dark')
      await switchTheme('light')
      await capture('light')
    } finally {
      await style.evaluate(node => node.remove())
      await switchTheme('dark')
    }
  }
  await pixels(
    '.report-footer',
    'footer',
    terminal.cols - 2 * left,
    1,
    left,
    footerRow,
  )
  return {
    bodyRows,
    page,
    pixels,
    tableWidth,
    sideLeft,
    sideWidth: sideWidth - 1 - reportPaneGap,
    firstRow,
  }
}

async function compareInk(
  terminal: TestTerminal,
  element: Locator,
  text: string,
) {
  const { background, color, underline } = await element.evaluate(node => {
    const style = getComputedStyle(node)
    // eslint-disable-next-line unicorn/consistent-function-scoping -- Runs inside Chromium.
    function rgb(value: string) {
      const [r, g, b] = value.match(/\d+/gu)!.map(Number)
      return { r, g, b }
    }
    return {
      color: rgb(style.color),
      background: style.backgroundColor.startsWith('rgb(')
        ? rgb(style.backgroundColor)
        : undefined,
      underline: style.textDecorationLine === 'underline',
    }
  })
  const match = terminal.findText(text)
  expect(match, text).toBeTruthy()
  const cell = terminal.cell(match!.row, match!.col)
  expect(cell.fg, text).toMatchObject(color)
  if (background) {
    expect(cell.bg, text).toMatchObject(background)
  }
  if (underline) {
    expect(cell.underline, text).toBe('single')
  }
}

let pages: ReturnType<typeof buildReportPreviews> | undefined

// Exercise each command's real CSV writer without opening a system dialog in CI.
export async function saveFixtureCsv(flow: string, file: string) {
  const ui = await import('../../../src/sea/opentui.mts')
  const native = await import('../../../src/sea/native-ui.mts')
  const session = await import('../../../src/utils/terminal/session.mts')
  const save = async (writer: (path: string) => Promise<string>) => {
    await writer(file)
  }
  const mocks = [
    vi.spyOn(session, 'canUseNativeUi').mockReturnValue(true),
    vi
      .spyOn(native, 'withNativeUi')
      .mockImplementation(async use => await use(ui)),
    vi
      .spyOn(ui, 'showAnalyticsDashboard')
      .mockImplementation(async (_, __, writer) => await save(writer)),
    vi
      .spyOn(ui, 'showNativeTable')
      .mockImplementation(async (_, __, ___, writer) => await save(writer)),
  ]
  const { analytics, audits, org, threats } = reportFixture
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  try {
    if (flow === 'analytics') {
      const { outputAnalytics } = await import(
        '../../../src/commands/analytics/output-analytics.mts'
      )
      await outputAnalytics(
        { ok: true, data: analytics } as Parameters<typeof outputAnalytics>[0],
        { filepath: '', outputKind: 'text', repo: '', scope: 'org', time: 7 },
      )
    } else if (flow === 'audit-log') {
      const { outputAuditLog } = await import(
        '../../../src/commands/audit-log/output-audit-log.mts'
      )
      await outputAuditLog(
        { ok: true, data: { results: audits, nextPage: '' } } as Parameters<
          typeof outputAuditLog
        >[0],
        { logType: '', orgSlug: org, outputKind: 'text', page: 1, perPage: 10 },
      )
    } else {
      const { outputThreatFeed } = await import(
        '../../../src/commands/threat-feed/output-threat-feed.mts'
      )
      await outputThreatFeed(
        { ok: true, data: { results: threats, nextPage: '' } },
        'text',
      )
    }
    return await readFile(file, 'utf8')
  } finally {
    for (const mock of mocks) {
      mock.mockRestore()
    }
    vi.unstubAllEnvs()
  }
}

export async function compareDashboard(
  terminal: TestTerminal,
  flow: string,
  rows: number,
  openPage: OpenPage,
) {
  const reports = await (pages ??= buildReportPreviews(reportFixture, [
    terminal.cols,
    rows,
  ]))
  const { bodyRows, page, pixels, sideLeft, sideWidth, tableWidth } =
    await openPreview(
      terminal,
      reports.find(report => report.name === flow)!.html,
      openPage,
    )
  const csv = decodeURIComponent(
    (await page.locator('#download').getAttribute('href'))!.split(',')[1]!,
  )
  async function compareCharts(action?: '+' | 'expand') {
    const frame = page.locator('.analytics-content pre:visible')
    if (action === 'expand') {
      await page.keyboard.press('-')
      await frame.locator('[data-alerts]').click()
    } else if (action) {
      await page.keyboard.press(action)
    }
    // Match each visible row, including blank lines and Braille chart cells.
    const expected = (await frame.textContent())!
      .split('\n')
      .map(line => line.trimEnd())
    const top = terminal.findText(action === 'expand' ? '▼ Top' : '▶ Top')!
    const bottom = terminal.findText('↑↓ Move')!.row - 1
    const visible = terminal.screen.getText().split('\n').slice(top.row, bottom)
    expect(visible.length).toBeGreaterThan(30)
    expect(visible.map(line => line.slice(top.col, -4).trimEnd())).toEqual(
      expected.slice(0, visible.length),
    )
    await pixels(
      '.analytics-content',
      action === '+' ? 'zoomed' : (action ?? 'charts'),
      terminal.cols - 6,
      visible.length,
    )
  }
  if (flow === 'analytics') {
    await compareCharts()
  } else {
    const selected = page.locator('.report-row[aria-selected=true]')
    const values = await selected.locator('span').allTextContents()
    await compareInk(terminal, selected, values[0]!)
    const screen = terminal.screen.getText()
    for (const label of await page
      .locator('.report-heading, .report-sort')
      .allTextContents()) {
      expect(screen).toContain(label)
    }
    expect(screen.replace(/ +/gu, ' ')).toContain('• ' + values.join(' '))
    await pixels(
      '.report-table',
      'table',
      tableWidth - 2,
      1 + (await page.getByRole('option').count()),
    )
    await pixels('.report-details', 'details', sideWidth, bodyRows, sideLeft)
    // CSS clips the line on screen but leaves the original value in the DOM.
    const detail = (await page.locator('#report-detail').textContent())!
      .split('\n')
      .map(line =>
        flow === 'threat-feed' &&
        isThreatLinkOrPackage(line) &&
        line.length > sideWidth
          ? line.slice(0, sideWidth - 1) + '…'
          : line,
      )
      .join('')
    const pane = screen
      .split('\n')
      .map(line => line.split('│').at(-2))
      .join('')
    expect(pane.replace(/\s/gu, '')).toContain(detail.replace(/\s/gu, ''))
  }
  return { csv, compareCharts }
}
