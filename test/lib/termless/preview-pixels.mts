/// <reference lib="dom" />
/* global Element, HTMLSpanElement, document, getComputedStyle */
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

import sharp from 'sharp'
import { expect } from 'vitest'

import type { TestTerminal } from '@termless/core'
import type { Page } from 'playwright'

type Placement = {
  x: number
  y: number
  z: number
  rows: number
  cols: number
  png: string
}

// Menlo at this size advances by ten pixels on macOS.
export const cellWidth = 10
export const cellFontSize = 16.61

export async function compareLegend(page: Page, terminal: TestTerminal) {
  const legend = await page.locator('.keys > span').evaluateAll(groups =>
    groups.map(group => {
      const content = group.querySelector('button') ?? group
      return {
        text: content.textContent,
        colors: Array.from(content.childNodes).flatMap(node => {
          const element = node instanceof Element ? node : content
          const [r, g, b] = getComputedStyle(element)
            .color.match(/\d+/gu)!
            .map(Number)
          return Array.from(node.textContent ?? '', () => ({ r, g, b }))
        }),
      }
    }),
  )
  for (const { colors, text } of legend) {
    const match = terminal.findText(text)
    expect(match, text).toBeTruthy()
    expect(
      colors.map(
        (_color, offset) => terminal.cell(match!.row, match!.col + offset).fg,
      ),
      text,
    ).toMatchObject(colors)
  }
  return legend
}

// The only input for the native image is the compiled CLI's terminal output.
export async function paintTerminal(
  page: Page,
  terminal: TestTerminal,
  {
    bars = [],
    columns,
    firstRow,
    left,
    lineHeight,
    offset = 0,
    rows,
  }: {
    left: number
    firstRow: number
    columns: number
    rows: number
    lineHeight: number
    offset?: number
    bars?: Placement[]
  },
) {
  const cells = terminal
    .getRows()
    .slice(firstRow, firstRow + rows)
    .map(row =>
      row
        .slice(left, left + columns)
        .map(({ bg, bold, char, fg, underline }) => ({
          char,
          fg,
          bg,
          bold,
          underline,
        })),
    )
  await page.setContent(
    `<style>*{box-sizing:border-box}body{margin:0;background:#18181b;color:white;font:${cellFontSize}px/${lineHeight}px Menlo;white-space:pre}span,img{position:absolute}span{letter-spacing:calc(${cellWidth}px - 1ch);text-underline-offset:0.18em}</style>`,
  )
  await page.evaluate(
    ({ bars, cells, firstRow, left, lineHeight, offset, width }) => {
      // eslint-disable-next-line unicorn/consistent-function-scoping -- This callback runs in Chromium.
      const rgb = (color: { r: number; g: number; b: number }) =>
        `rgb(${color.r},${color.g},${color.b})`
      const canvas = getComputedStyle(document.body).backgroundColor
      const fragment = document.createDocumentFragment()
      for (const [r, row] of cells.entries()) {
        let previousColor = ''
        for (const [c, cell] of row.entries()) {
          const span = document.createElement('span')
          span.textContent = cell.char
          span.style.cssText = `left:${c * width}px;top:${r * lineHeight - offset}px;width:${width}px;height:${lineHeight}px`
          if (cell.bold) {
            span.style.fontWeight = 'bold'
          }
          if (cell.underline) {
            span.style.textDecoration = 'underline'
          }
          if (cell.bg) {
            span.style.backgroundColor = rgb(cell.bg)
          }
          if (cell.fg) {
            span.style.color = rgb(cell.fg)
          }
          // The canvas already paints the default background.
          const filled = cell.bg && span.style.backgroundColor !== canvas
          if (filled) {
            const background = span.cloneNode(false) as HTMLSpanElement
            background.style.zIndex = '0'
            fragment.append(background)
          }
          // Chart spans paint their background at each color boundary.
          // Keep the rest transparent so adjacent glyphs and Kitty bars can overlap.
          if (bars.length || !filled || previousColor === span.style.color) {
            span.style.background = 'transparent'
          }
          previousColor = span.style.color
          span.style.zIndex = '2'
          // Menlo's fallback block glyph can extend past its own cell.
          if (c === row.length - 1) {
            span.style.overflow = 'hidden'
          }
          // Keep underlined spaces and backgrounds that cover a glyph edge.
          if (
            cell.underline ||
            (cell.char && cell.char !== ' ') ||
            span.style.backgroundColor !== 'transparent'
          ) {
            fragment.append(span)
          }
        }
      }
      document.body.append(fragment)
      return Promise.all(
        bars.map(async bar => {
          const img = document.createElement('img')
          img.src = 'data:image/png;base64,' + bar.png
          img.style.cssText = `z-index:${bar.z < 0 ? 1 : 3};left:${(bar.x - left) * width}px;top:${(bar.y - firstRow) * lineHeight - offset}px;width:${bar.cols * width}px;height:${bar.rows * lineHeight}px`
          document.body.append(img)
          await img.decode()
        }),
      )
    },
    { cells, bars, left, firstRow, lineHeight, offset, width: cellWidth },
  )
}

// Capture the DOM before painting the PTY, which can reuse the same page.
// Help checks its scrollbar separately because the thumb rounds to whole cells.
export async function compareSection(
  name: string,
  page: Page,
  terminal: TestTerminal,
  region: Parameters<typeof paintTerminal>[2],
  expected: Buffer,
  height: number,
  skipRight = 0,
) {
  const width = region.columns * cellWidth
  await paintTerminal(page, terminal, region)
  const actual = await page.screenshot({ clip: { x: 0, y: 0, width, height } })
  await expectPreviewPixels(name, expected, actual, width - skipRight, height)
}

export async function expectPreviewPixels(
  name: string,
  expected: Buffer,
  actual: Buffer,
  contentWidth: number,
  height: number,
) {
  const directory = process.env['SOCKET_CLI_NATIVE_TEST_ARTIFACTS']
  if (directory) {
    await Promise.all([
      writeFile(path.join(directory, `${name}-mockup.png`), expected),
      writeFile(path.join(directory, `${name}-native.png`), actual),
    ])
  }
  const [a, b] = await Promise.all(
    [actual, expected].map(png =>
      sharp(png)
        .extract({ left: 0, top: 0, width: contentWidth, height })
        .removeAlpha()
        .raw()
        .toBuffer(),
    ),
  )
  // Locate the first differing pixel only when the full buffers differ.
  if (a.equals(b)) {
    return
  }
  const mismatch = a.findIndex((value, i) => value !== b[i])
  if (mismatch !== -1) {
    throw new Error(
      `First differing pixel at (${Math.floor(mismatch / 3) % contentWidth}, ${Math.floor(mismatch / 3 / contentWidth)}). See the ${name} mockup and native captures.`,
    )
  }
}
