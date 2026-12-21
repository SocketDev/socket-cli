/// <reference lib="dom" />
/* global getComputedStyle */
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { chromium } from 'playwright'
import { expect, onTestFinished, vi } from 'vitest'

import {
  cellFontSize,
  cellWidth,
  compareLegend,
  expectPreviewPixels,
  paintTerminal,
} from './preview-pixels.mts'
import { buildImagePreview } from '../../../scripts/refresh/header/image-preview.mts'
import { buildReportPreviews } from '../../../scripts/refresh/header/report-preview.mjs'
import { optimizeImages } from '../../../src/commands/optimize/images/optimize.mts'
import { terminalScrollbar } from '../../../src/utils/terminal/help/palette.mts'
import {
  panelGutter,
  panelInset,
} from '../../../src/utils/terminal/help/resize.mts'
import {
  reportLayout,
  reportPaneGap,
} from '../../../src/utils/terminal/report-layout.mts'
import { reportFixture } from '../native/tui-api.mts'

import type { TestTerminal } from '@termless/core'
import type { Locator } from 'playwright'

async function openPreview(
  terminal: TestTerminal,
  html: string,
  saveImages = false,
) {
  const browser = await chromium.launch({ channel: 'chrome' })
  onTestFinished(() => browser.close())
  const context = await browser.newContext({
    viewport: { width: 1800, height: 1080 },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  await page.setContent(html)
  if (saveImages) {
    await page.evaluate(() => {
      Object.defineProperty(globalThis, 'showDirectoryPicker', {
        value: async () => ({}),
      })
    })
    await page.locator('#save-all').click()
    await page.locator('#save-all').waitFor({ state: 'hidden' })
  }
  const command = await page.locator('.header-command b').innerText()
  const title = await page.locator('legend').innerText()
  const frame = terminal.findText('╭─ ' + title)
  expect(frame, title).toBeTruthy()
  expect(terminal.findText(command)?.row).toBeLessThan(frame!.row)
  const legend = await compareLegend(page, terminal)
  const keys = terminal.findText(legend.map(group => group.text).join('   '))
  const link = page.locator('#export')
  const csv = terminal.findText(await link.innerText())!
  await compareInk(terminal, link, await link.innerText())
  expect(keys?.row).toBe(csv.row)
  expect(keys!.col).toBeLessThan(csv.col)
  const native = await context.newPage()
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
        &:not(#image-reason) { background:var(--console-bg) }
        & pre { font:var(--report-text) }
        & .report-heading { margin-bottom:0 }
        & .report-grid { padding-block:0; border-bottom:0; border-radius:0 }
        & .report-grid span { overflow:visible }
        & .terminal-scroll { overflow:visible; padding:0 }
        & #list { line-height:${lineHeight}px }
        /* A terminal can't center one cell between two columns. */
        & [data-status] { justify-content:flex-start }
      }
    `,
    })
    async function capture(theme: 'dark' | 'light') {
      const expected = await page.screenshot({ clip })
      await paintTerminal(native, terminal, {
        left: x,
        firstRow: y,
        columns,
        rows,
        lineHeight,
      })
      await expectPreviewPixels(
        [flow, theme, state].join('-'),
        expected,
        await native.screenshot({ clip }),
        width,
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
    flow === 'images' && !(await page.locator('#save-all').isVisible())
      ? 'check-footer'
      : 'footer',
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
) {
  const reports = await (pages ??= buildReportPreviews(reportFixture, [
    terminal.cols,
    rows,
  ]))
  const { bodyRows, page, pixels, sideLeft, sideWidth, tableWidth } =
    await openPreview(
      terminal,
      reports.find(report => report.name === flow)!.html,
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
      .locator('.report-heading, .report-columns span')
      .allTextContents()) {
      expect(screen).toContain(label)
    }
    expect(screen.replace(/ +/gu, ' ')).toContain('• ' + values.join(' '))
    await pixels(
      '.report-table',
      'table',
      tableWidth - 2,
      2 + (await page.getByRole('option').count()),
    )
    await pixels('.report-details', 'details', sideWidth, bodyRows, sideLeft)
    const detail = await page.locator('#report-detail').innerText()
    const pane = screen
      .split('\n')
      .map(line => line.split('│').at(-2))
      .join('')
    expect(pane.replace(/\s/gu, '')).toContain(detail.replace(/\s/gu, ''))
  }
  return { csv, compareCharts }
}

async function openImagePreview(
  terminal: TestTerminal,
  folder: string,
  saved = false,
) {
  const rows = (await optimizeImages(folder, false)).map(row => ({
    ...row,
    file: 'logos/' + path.basename(row.file),
  }))
  return await openPreview(
    terminal,
    await buildImagePreview(
      rows,
      async key => await readFile(path.join(folder, key + '.svg')),
    ),
    saved,
  )
}

export async function compareImageReasons(
  terminal: TestTerminal,
  folder: string,
) {
  const { bodyRows, page, pixels, tableWidth } = await openImagePreview(
    terminal,
    folder,
  )
  // Leave one gap and the scrollbar outside the first page of rows.
  await pixels(
    '#image-table',
    'issues',
    tableWidth - 2 - terminalScrollbar.gutter,
    bodyRows,
  )
  const dialog = page.getByRole('dialog')
  const table = () =>
    terminal.screen
      .getText()
      .split('\n')
      .map(line => line.split('│')[1] ?? '')
  async function check(
    status: 'error' | 'skipped',
    symbol: string,
    file: string,
    above: boolean,
  ) {
    const row = page.getByRole('option').filter({ hasText: file })
    const icon = row.locator('[data-status="' + status + '"]')
    const lines = table()
    const index = lines.findIndex(line => line.includes(file))
    expect(index, file).toBeGreaterThan(0)
    // Count the left border, and avoid the duplicate name in the details pane.
    const col = lines[index]!.indexOf(symbol) + 1
    expect(col).toBeGreaterThan(0)
    await row.click({ position: { x: 12, y: 8 } })
    terminal.click(lines[index]!.indexOf(file) + 1, index)
    await terminal.waitForStable(100)
    expect(await dialog.isVisible()).toBe(false)
    expect(table()[index]).toContain('•')
    const before = table()
    const view = page.locator('#image-rows')
    await icon.hover()
    const original = await view.screenshot()
    await icon.click()
    terminal.click(col, index)
    const message = await dialog.innerText()
    expect(before.join('')).not.toContain(message)
    const anchor = (await icon.boundingBox())!
    const popup = (await dialog.boundingBox())!
    expect(popup.x + popup.width / 2).toBeCloseTo(
      anchor.x + anchor.width / 2,
      0,
    )
    expect(above ? popup.y + popup.height : popup.y).toBeCloseTo(
      above ? anchor.y : anchor.y + anchor.height,
      0,
    )
    expect((await view.screenshot()).equals(original)).toBe(false)
    const line = index + (above ? -1 : 1)
    await expect.poll(() => table()[line]).toContain(message)
    const start = table()[line]!.indexOf(message) + 1
    expect(Math.abs(start + message.length / 2 - col)).toBeLessThanOrEqual(1)
    await pixels('#image-reason', status, message.length, 1, start, line)
    await page.keyboard.press('Escape')
    terminal.press('Escape')
    await expect.poll(table).toEqual(before)
    expect(await dialog.isVisible()).toBe(false)
    await icon.hover()
    expect((await view.screenshot()).equals(original)).toBe(true)
  }
  await check('error', '✖', 'broken.svg', false)
  terminal.press('ArrowUp')
  await terminal.waitFor('text31.svg')
  await page.keyboard.press('ArrowUp')
  await check('skipped', '⏭', 'text31.svg', true)
}

export async function compareImages(
  terminal: TestTerminal,
  folder: string,
  saved = false,
) {
  const { firstRow, page, pixels, sideLeft, sideWidth, tableWidth } =
    await openImagePreview(terminal, folder, saved)
  const headings = page.locator('#headings')
  const size = page.locator('#image-preview-size')
  async function compareRows(state: string) {
    // Termless writes a space for the trailing cell of the wide disk icon.
    const screen = terminal.screen.getText().replaceAll('💾 ', '💾')
    const header = await headings.innerText()
    expect(screen).toContain(header)
    const lines = screen.split('\n')
    const start = lines.findIndex(line => line.includes(header))
    const labels = await page.getByRole('option').allTextContents()
    for (const [index, label] of labels.entries()) {
      expect(lines[start + 1 + index]).toContain(label.trimEnd())
    }
    const selected = page.locator('.report-row[aria-selected=true]')
    expect(screen).toContain('• ' + (await selected.textContent())!.trimEnd())
    await pixels('#image-table', state, tableWidth - 1, labels.length + 1)
  }
  if (saved) {
    const link = terminal.findText('csv 💾')!
    terminal.type('\x1b[<35;' + (link.col + 1) + ';' + (link.row + 1) + 'M')
    await terminal.waitFor('Click to save CSV')
    await expect
      .poll(() => terminal.cell(link.row, link.col).underline)
      .toBe('dotted')
  }
  await compareRows(saved ? 'saved' : 'table')
  await pixels(
    '#image-preview-size',
    'size',
    sideWidth,
    1,
    sideLeft,
    firstRow + 1,
  )
  expect(terminal.screen.getText()).toContain(await size.innerText())
  await Promise.all(
    (await headings.locator('button').all()).map(
      async button =>
        await compareInk(terminal, button, await button.innerText()),
    ),
  )
  return {
    async zoomOut() {
      await page.keyboard.press('-')
      expect(terminal.screen.getText()).toContain(await size.innerText())
      await pixels(
        '#image-preview-size',
        'zoomed',
        sideWidth,
        1,
        sideLeft,
        firstRow + 1,
      )
      await page.keyboard.press('+')
    },
    async sort() {
      await headings.getByText('Savings').click()
      await compareRows('sorted')
    },
  }
}
