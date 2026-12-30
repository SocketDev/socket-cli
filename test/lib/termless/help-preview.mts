/// <reference lib="dom" />
/* global Element, HTMLCanvasElement, document, getComputedStyle, requestAnimationFrame */
// Paint the native PTY's cells and Kitty RGBA placements at fixed cell metrics.
// Chromium draws both sets of glyphs so font rasterizers cannot mask layout bugs.
import { inflateSync } from 'node:zlib'

import { chromium } from 'playwright'
import sharp from 'sharp'
import { expect, onTestFinished } from 'vitest'

import {
  cellFontSize,
  cellWidth,
  compareLegend,
  compareSection,
} from './preview-pixels.mts'
import { buildLogoEditor } from '../../../scripts/refresh/header/editor.mts'
import { buildStandaloneHelp } from '../../../scripts/refresh/header/help-preview.mts'
import { servePreviews } from '../../../scripts/test/preview-server.mts'
import { blockLogoGap } from '../../../src/utils/terminal/header/block-logo.mts'

import type { TestTerminal } from '@termless/core'

function visibleBars(output: string) {
  const images = new Map<
    string,
    { pixels: Buffer; width: number; height: number }
  >()
  const placed = new Map<
    string,
    {
      x: number
      y: number
      cols: number
      rows: number
      offset: number
      z: number
    }
  >()
  // OpenTUI's bar writer saves the cursor, positions and displays the image,
  // then restores it. Logo PNGs and individual logo layers use other formats.
  for (const match of output.matchAll(
    // eslint-disable-next-line no-control-regex -- Match Kitty graphics escape sequences.
    /(?:\x1b7\x1b\[(\d+);(\d+)H)?\x1b_G([^;]+);([^\x1b]*)\x1b\\/gu,
  )) {
    const fields = Object.fromEntries(
      match[3]!.split(',').map(pair => pair.split('=')),
    )
    const id = fields.i
    if (!id) {
      continue
    }
    if (fields.a === 'd') {
      placed.delete(id)
      continue
    }
    if (fields.a === 'T' && fields.f === '32' && fields.r && fields.p === '1') {
      images.set(id, {
        width: Number(fields.s),
        height: Number(fields.v),
        pixels: inflateSync(Buffer.from(match[4]!, 'base64')),
      })
    }
    if (match[1] && images.has(id) && (fields.a === 'p' || fields.a === 'T')) {
      placed.set(id, {
        x: Number(match[2]) - 1,
        y: Number(match[1]) - 1,
        cols: Number(fields.c),
        rows: Number(fields.r),
        z: Number(fields.z ?? 0),
        offset: Number(fields.y ?? 0),
      })
    }
  }
  return Promise.all(
    Array.from(placed, async ([id, placement]) => {
      const { height, pixels, width } = images.get(id)!
      const png = await sharp(pixels, { raw: { width, height, channels: 4 } })
        .extract({
          left: 0,
          top: placement.offset,
          width,
          height: placement.rows * 16,
        })
        .png()
        .toBuffer()
      return { ...placement, png: png.toString('base64') }
    }),
  )
}

// The mockup's detail column must match the native terminal.
const detailColumn = (root: Element) => {
  const mark = root.querySelector('canvas.logo')!.getBoundingClientRect()
  const meta = root.querySelector('.meta')!.getBoundingClientRect()
  const cell = document.createElement('span')
  cell.style.cssText = 'position:absolute;width:1ch'
  root.append(cell)
  const width = cell.getBoundingClientRect().width
  cell.remove()
  return Math.round((meta.left - mark.left) / width)
}

function headerDetails(root: Element) {
  return [root, ...root.querySelectorAll('b,span,button')].map(el => {
    const { color, font } = getComputedStyle(el)
    return { color, font, text: el.textContent, label: el.ariaLabel }
  })
}

// Both themes use the same markup. Build it once for this test file.
let helpHtml: ReturnType<typeof buildStandaloneHelp> | undefined
let designerHtml: ReturnType<typeof buildLogoEditor> | undefined

export async function createHelpComparison(
  terminal: TestTerminal,
  colorScheme: 'light' | 'dark',
) {
  const browser = await chromium.launch({
    channel: 'chrome',
    ignoreDefaultArgs: ['--hide-scrollbars'],
  })
  onTestFinished(() => browser.close())
  const [help, editor] = await Promise.all([
    (helpHtml ??= buildStandaloneHelp()),
    (designerHtml ??= buildLogoEditor()),
  ])
  const origin = await servePreviews(
    new Map([
      ['/help', help],
      ['/editor', editor],
    ]),
  )
  const newPage = () =>
    browser.newPage({
      viewport: { width: 1800, height: 950 },
      colorScheme,
      reducedMotion: 'reduce',
    })

  // Keep each interaction isolated without rebuilding the preview or
  // starting Chrome again for every screenshot.
  return async (state: 'category' | 'focus' | 'hover' | 'expanded') => {
    let designerHeader: ReturnType<typeof headerDetails> | undefined
    let designerColumn: number | undefined
    // Close the editor tab before opening the help page we will drive with keys.
    if (state === 'category') {
      const designer = await newPage()
      await designer.goto(origin + '/editor')
      designerHeader = await designer.locator('.meta').evaluate(headerDetails)
      designerColumn = await designer
        .locator('#view .head')
        .evaluate(detailColumn)
      const padding = await designer.locator('#view > summary').evaluate(el => {
        const style = getComputedStyle(el)
        return [style.paddingLeft, style.paddingRight].map(value =>
          Number.parseFloat(value),
        )
      })
      expect(padding[0]).toBeGreaterThanOrEqual(8)
      expect(padding[1]).toBe(padding[0])
      const logoGap = () =>
        designer.locator('.help-preview .head').evaluate(head => {
          const mark = head.querySelector(
            '#generated-header-logo:not([hidden]), .logo-slot:not([hidden]), .unicode-block-logo:not([hidden])',
          )!
          return (
            head.querySelector('.meta')!.getBoundingClientRect().left -
            mark.getBoundingClientRect().right
          )
        })
      const fallback = designer.locator('#view').getByRole('button', {
        name: 'Show block fallback',
        exact: true,
      })
      expect(await fallback.isVisible()).toBe(true)
      await fallback.click()
      const logo = designer.getByRole('img', {
        name: 'Socket logo, Unicode block fallback',
      })
      expect(await logo.isVisible()).toBe(true)
      // Match the gap used by the native block header.
      const column = await logo.evaluate(el => {
        const context = document.createElement('canvas').getContext('2d')!
        context.font = getComputedStyle(el).font
        return context.measureText('0').width
      })
      expect(await logoGap()).toBeCloseTo(blockLogoGap * column, 0)
      await designer.close()
    }
    const page = await newPage()
    await page.goto(origin + '/help')
    if (state === 'category') {
      expect(await page.locator('.meta').evaluate(headerDetails)).toEqual(
        designerHeader,
      )
      const columnInHelp = await page
        .locator('#view .head')
        .evaluate(detailColumn)
      expect(columnInHelp).toBe(designerColumn)
      expect(terminal.findText('socket --help')!.col).toBe(columnInHelp)
      const scrollModes = await page
        .locator('html, body, #console .shell, #console .head, #list')
        .evaluateAll(elements =>
          elements.map(el => getComputedStyle(el).overscrollBehavior),
        )
      expect(scrollModes).toEqual(Array(5).fill('none'))
      const legend = await compareLegend(page, terminal)
      expect(legend.map(group => group.text)).toEqual([
        '↑↓ Move',
        'fn+↑↓ Page',
        '⇄ Expand',
        '↵ Details',
        'q/esc Quit',
      ])
    }
    const expanded = state === 'expanded'
    const label = terminal.findText(
      expanded ? '▼ socket fix' : '▶ Scan project',
    )!
    const left = label.col - (expanded ? 4 : 2)
    const columns = terminal.cols - 2 * left
    const width = columns * cellWidth
    const height = expanded ? 16 : 160
    // At 16.61px, Menlo on macOS has a ten-pixel advance. Keep the
    // mockup's real gutter and scrollbar, and align the outer list edges.
    await page.addStyleTag({
      content: `
      #list { position:fixed;left:0;top:0;background:var(--console-bg);
        width:${width}px; --terminal-scroll-inset:0px; font-family:Menlo;
        font-size:${cellFontSize}px; height:288px; max-height:none; }
      #console { overflow:visible }
    `,
    })
    const list = page.locator('#list')
    // Drive both screens with the same keys. A click can leave a hover on
    // the row that moves under the pointer as the previous group closes.
    await page.bringToFront()
    await page.mouse.move(1799, 949)
    const category = list.locator(':scope > details[open] > summary')
    await category.focus()
    await category.and(page.locator(':focus')).waitFor()
    await page.keyboard.press('ArrowDown')
    const fixCategory = list
      .locator(':scope > details > summary')
      .filter({ hasText: /^Fix vulns$/u })
    await fixCategory.and(page.locator(':focus')).waitFor()
    await page.keyboard.press('Enter')
    await list
      .locator('[open] > .commands > [data-cmd="fix"] > summary')
      .waitFor()
    if (state !== 'category') {
      await page.keyboard.press('ArrowRight')
      await list.locator('[data-cmd="fix"] > summary:focus-visible').waitFor()
    }
    if (state === 'hover') {
      await page.locator('[data-cmd="patch"] > summary').hover()
    }
    if (expanded) {
      await page.keyboard.press('Enter')
      // Wait for the details toggle to finish moving the heading into view.
      await page.evaluate(
        () =>
          new Promise(resolve => {
            requestAnimationFrame(() => requestAnimationFrame(resolve))
          }),
      )
    }
    const bounds = (await list.boundingBox())!
    const header = expanded
      ? (await page.locator('[data-cmd="fix"] > summary').boundingBox())!
      : bounds
    const clip = {
      x: Math.round(bounds.x),
      // A long details list can pin its heading to the top of the terminal.
      y: Math.round(header.y) + (expanded ? 16 : 0),
      width,
      height,
    }
    const expected = await page.screenshot({ clip })
    if (expanded) {
      const leaders = page.locator('[data-cmd="fix"][open] .detail-leader')
      const longest = page
        .locator('[data-cmd="fix"][open] dl div')
        .filter({ hasText: 'Skip failed and blocked build roots' })
        .locator('.detail-leader')
      const firstDescription = page.locator('[data-cmd="fix"][open] dd').first()
      const descriptionLines = () =>
        firstDescription.evaluate(description => {
          const range = document.createRange()
          range.selectNodeContents(description)
          return Array.from(range.getClientRects(), line => line.left)
        })
      const resize = (pixels: number) =>
        list.evaluate((element, width) => {
          element.style.width = width + 'px'
        }, pixels)
      await resize(760)
      await longest.waitFor({ state: 'hidden' })
      const narrow = (await leaders.first().textContent())!.length
      const narrowLines = await descriptionLines()
      expect(narrowLines.length).toBeGreaterThan(1)
      expect(new Set(narrowLines).size).toBe(1)
      await resize(1240)
      await longest.waitFor({ state: 'visible' })
      expect(await descriptionLines()).toHaveLength(1)
      expect((await leaders.first().textContent())!.length).toBeGreaterThan(
        narrow,
      )
      await resize(760)
      await longest.waitFor({ state: 'hidden' })
      expect((await leaders.first().textContent())!.length).toBe(narrow)
      expect(await descriptionLines()).toEqual(narrowLines)

      // Reuse this browser to check the mockup at its minimum width.
      const grip = page.locator('[data-side="right"]')
      const dimensions = page.locator('#preview-dimensions')
      await grip.press('Home')
      await dimensions.waitFor({ state: 'hidden' })
      expect(await grip.getAttribute('aria-valuenow')).toBe('64')
      expect(await firstDescription.isVisible()).toBe(true)
      await grip.press('End')
      await dimensions.waitFor({ state: 'hidden' })
      expect(await firstDescription.isVisible()).toBe(true)
    }
    const firstRow = expanded ? label.row : label.row - 1
    const scrollbar = terminal
      .getRows()
      .slice(firstRow, firstRow + height / 16 + 1)
      .map(row => row[left + columns - 1])
    expect(scrollbar, 'Native scrollbar track and thumb').toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          bg: expect.objectContaining({ r: 37, g: 37, b: 39 }),
          fg: expect.objectContaining({ r: 154, g: 158, b: 163 }),
          char: expect.stringMatching(/[█▀▄]/u),
        }),
      ]),
    )
    const bars = await visibleBars(terminal.output.getText())
    const contentWidth = width - cellWidth
    await compareSection(
      ['help', colorScheme, state].join('-'),
      page,
      terminal,
      {
        left,
        firstRow,
        columns,
        rows: height / 16 + 1,
        lineHeight: 16,
        offset: 8,
        bars,
      },
      expected,
      height,
      cellWidth,
    )
    const browserScrollbar = await sharp(expected)
      .extract({ left: contentWidth, top: 0, width: cellWidth, height })
      .removeAlpha()
      .raw()
      .toBuffer()
    expect(
      browserScrollbar.includes(Buffer.from([154, 158, 163])),
      'Mockup thumb in the scrollbar column',
    ).toBe(true)
    await page.close()
  }
}
