/// <reference lib="dom" />
/* global Element, HTMLCanvasElement, HTMLSpanElement, document, getComputedStyle, requestAnimationFrame */
// Paint the native PTY's cells and Kitty RGBA placements at fixed cell metrics.
// Chromium draws both sets of glyphs so font rasterizers cannot mask layout bugs.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { inflateSync } from 'node:zlib'

import { chromium } from 'playwright'
import sharp from 'sharp'
import { expect, onTestFinished } from 'vitest'

import { buildLogoEditor } from '../../../scripts/refresh/header/editor.mts'
import { buildStandaloneHelp } from '../../../scripts/refresh/header/help-preview.mts'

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
  const html = await (helpHtml ??= buildStandaloneHelp())
  const newPage = () =>
    browser.newPage({
      viewport: { width: 1800, height: 950 },
      colorScheme,
      reducedMotion: 'reduce',
    })

  // Keep each interaction isolated without rebuilding the preview or
  // starting Chrome again for every screenshot.
  return async (state: 'category' | 'focus' | 'hover' | 'expanded') => {
    const page = await newPage()
    await page.setContent(html)
    if (state === 'category') {
      const designer = await newPage()
      await designer.setContent(await (designerHtml ??= buildLogoEditor()))
      const header = await page.locator('.meta').evaluate(headerDetails)
      expect(await designer.locator('.meta').evaluate(headerDetails)).toEqual(
        header,
      )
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
            '.logo-slot:not([hidden]), .unicode-block-logo:not([hidden])',
          )!
          return (
            head.querySelector('.meta')!.getBoundingClientRect().left -
            mark.getBoundingClientRect().right
          )
        })
      expect(await logoGap()).toBeGreaterThan(0)
      const fallback = designer.getByRole('button', {
        name: 'Fallback',
        exact: true,
      })
      expect(await fallback.isVisible()).toBe(true)
      await fallback.click()
      const logo = designer.getByRole('img', {
        name: 'Socket logo, Unicode block fallback',
      })
      expect(await logo.isVisible()).toBe(true)
      // The native block header leaves one text column before the details.
      const column = await logo.evaluate(el => {
        const context = document.createElement('canvas').getContext('2d')!
        context.font = getComputedStyle(el).font
        return context.measureText('0').width
      })
      expect(await logoGap()).toBeCloseTo(column, 0)
      await designer.close()
      const scrollModes = await page
        .locator('html, body, #console .shell, #console .head, #list')
        .evaluateAll(elements =>
          elements.map(el => getComputedStyle(el).overscrollBehavior),
        )
      expect(scrollModes).toEqual(Array(5).fill('none'))
      const legend = await page.locator('.keys > span').evaluateAll(groups =>
        groups.map(group => ({
          text: group.textContent,
          colors: Array.from(group.childNodes).flatMap(node => {
            const element = node instanceof Element ? node : group
            const [r, g, b] = getComputedStyle(element)
              .color.match(/\d+/gu)!
              .map(Number)
            return Array.from(node.textContent ?? '', () => ({ r, g, b }))
          }),
        })),
      )
      expect(legend.map(group => group.text)).toEqual([
        '↑↓ Move',
        '⇄ Expand',
        '↵ Details',
        'fn+↑↓ Scroll',
        'q Quit',
      ])
      for (const { colors, text } of legend) {
        const match = terminal.findText(text)
        expect(match, text).toBeTruthy()
        expect(
          colors.map(
            (_color, offset) =>
              terminal.cell(match!.row, match!.col + offset).fg,
          ),
          text,
        ).toMatchObject(colors)
      }
    }
    const expanded = state === 'expanded'
    const label = terminal.findText(
      expanded ? '▼ socket fix' : '▶ Scan project',
    )!
    const left = label.col - (expanded ? 4 : 2)
    const columns = terminal.cols - 2 * left
    const width = columns * 10
    const height = expanded ? 16 : 160
    // At 16.61px, Menlo on macOS has a ten-pixel advance. Keep the
    // mockup's real gutter and scrollbar, and align the outer list edges.
    await page.addStyleTag({
      content: `
      #list { position:fixed;left:0;top:0;background:var(--console-bg);
        width:${width}px; --list-inset:0px; font-family:Menlo;
        font-size:16.61px; height:320px; max-height:none; }
      #console { overflow:visible }
    `,
    })
    const list = page.locator('#list')
    await list.locator(':scope > details > summary').nth(1).click()
    await page.mouse.move(1799, 949)
    if (state !== 'category') {
      await page.keyboard.press('ArrowRight')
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
    const cells = terminal
      .getRows()
      .slice(firstRow, firstRow + height / 16 + 1)
      .map(row =>
        row
          .slice(left, left + columns)
          .map(({ bg, char, fg }) => ({ char, fg, bg })),
      )
    const scrollbar = cells.map(row => row.at(-1))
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
    await page.setContent(
      '<style>*{box-sizing:border-box}body{margin:0;background:#18181b;color:white;font:16.61px/16px Menlo;white-space:pre}span,img{position:absolute}</style>',
    )
    await page.evaluate(
      ({ bars, cells, firstRow, left }) => {
        // eslint-disable-next-line unicorn/consistent-function-scoping -- This callback runs in Chromium.
        const rgb = (color: { r: number; g: number; b: number }) =>
          `rgb(${color.r},${color.g},${color.b})`
        for (const [r, row] of cells.entries()) {
          for (const [c, cell] of row.entries()) {
            const span = document.createElement('span')
            span.textContent = cell.char
            span.style.cssText = `left:${c * 10}px;top:${r * 16 - 8}px;width:10px;height:16px`
            if (cell.bg) {
              span.style.backgroundColor = rgb(cell.bg)
            }
            if (cell.fg) {
              span.style.color = rgb(cell.fg)
            }
            const background = span.cloneNode(false) as HTMLSpanElement
            background.style.zIndex = '0'
            span.style.background = 'transparent'
            span.style.zIndex = '2'
            // Menlo's fallback block glyph can extend past its own cell.
            if (c === row.length - 1) {
              span.style.overflow = 'hidden'
            }
            document.body.append(background, span)
          }
        }
        return Promise.all(
          bars.map(async bar => {
            const img = document.createElement('img')
            img.src = 'data:image/png;base64,' + bar.png
            img.style.cssText = `z-index:${bar.z < 0 ? 1 : 3};left:${(bar.x - left) * 10}px;top:${(bar.y - firstRow) * 16 - 8}px;width:${bar.cols * 10}px;height:${bar.rows * 16}px`
            document.body.append(img)
            await img.decode()
          }),
        )
      },
      { cells, bars, left, firstRow },
    )
    const actual = await page.screenshot({ clip: { ...clip, x: 0, y: 0 } })
    const directory = process.env['SOCKET_CLI_NATIVE_TEST_ARTIFACTS']
    if (directory) {
      await Promise.all([
        fs.writeFile(
          path.join(directory, `help-${state}-mockup.png`),
          expected,
        ),
        fs.writeFile(path.join(directory, `help-${state}-native.png`), actual),
      ])
    }
    // The thumb can round to different vertical positions in a browser
    // and terminal. Compare its column separately, and diff every pixel
    // in the content and the blank column next to it.
    const contentWidth = width - 10
    const [a, b] = await Promise.all(
      [actual, expected].map(png =>
        sharp(png)
          .extract({ left: 0, top: 0, width: contentWidth, height })
          .removeAlpha()
          .raw()
          .toBuffer(),
      ),
    )
    const browserScrollbar = await sharp(expected)
      .extract({ left: contentWidth, top: 0, width: 10, height })
      .removeAlpha()
      .raw()
      .toBuffer()
    expect(
      browserScrollbar.includes(Buffer.from([154, 158, 163])),
      'Mockup thumb in the scrollbar column',
    ).toBe(true)
    const mismatch = a.findIndex((value, i) => value !== b[i])
    expect(
      mismatch,
      `First differing pixel at (${Math.floor(mismatch / 3) % contentWidth}, ${Math.floor(mismatch / 3 / contentWidth)}). See the ${state} mockup and native captures.`,
    ).toBe(-1)
    await page.close()
  }
}
