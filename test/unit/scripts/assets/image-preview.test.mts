/// <reference lib="dom" />
/* global document, getComputedStyle */
import { isBuiltin } from 'node:module'

import { chromium } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'

import {
  appliedImages,
  buildImagePreview,
  imageCommand,
  sampleImageSession,
  sampleImageSource,
  sampleImages,
  sampleTable,
  scrollImages,
} from '../../../../scripts/refresh/header/image-preview.mts'
import {
  previewMenu,
  reportPage,
} from '../../../../scripts/refresh/header/serve-editor.mts'
import { imageThumbnail } from '../../../../src/commands/optimize/images/preview.mts'
import {
  imageCsv,
  imageTable,
} from '../../../../src/commands/optimize/images/report.mts'
import { defaultImageSort } from '../../../../src/utils/terminal/image-report.mts'

const sortedTable = sampleTable.sorted(defaultImageSort)
const html = buildImagePreview(sampleImages)
const rgb = (values: number[]) => 'rgb(' + values.slice(0, 3).join(', ') + ')'

async function openReport(
  colorScheme: 'dark' | 'light',
  menu = '',
  source = html,
) {
  const browser = await chromium.launch({ channel: 'chrome' })
  onTestFinished(() => browser.close())
  const page = await browser.newPage({
    colorScheme,
    reducedMotion: 'reduce',
    viewport: { width: 1360, height: 900 },
  })
  page.setDefaultTimeout(10_000)
  await page.setContent((await source).replace('<body>', () => '<body>' + menu))
  await page.evaluate(() => {
    Object.defineProperties(globalThis, {
      showDirectoryPicker: {
        value: async () => {
          document.body.dataset.picked = 'folder'
          if (document.body.dataset.cancel) {
            throw new DOMException('Canceled', 'AbortError')
          }
          return {}
        },
      },
      showSaveFilePicker: {
        value: async ({ suggestedName }: { suggestedName: string }) => {
          document.body.dataset.picked = suggestedName
          if (document.body.dataset.cancel) {
            throw new DOMException('Canceled', 'AbortError')
          }
          return {
            name: 'sales q.csv',
            async createWritable() {
              return {
                async write(value: string) {
                  document.body.dataset.csv = value
                },
                async close() {
                  document.body.dataset.closed = 'true'
                },
              }
            },
          }
        },
      },
    })
  })
  return page
}

async function mockNativePicker() {
  const picker = vi
    .spyOn(
      await import('../../../../src/sea/save-picker.mts'),
      'pickDestination',
    )
    .mockResolvedValue(undefined)
  onTestFinished(() => {
    picker.mockRestore()
  })
  return picker
}

it.skipIf(!isBuiltin('node:ffi')).each(['light', 'dark'] as const)(
  'matches the %s OpenTUI rows, selection, details and picker cancellation',
  async theme => {
    const { testRender } = await import('@opentui/solid')
    const { mountImageReport } = await import('../../../../src/sea/opentui.mts')
    const page = await openReport(theme)
    const finish = vi.fn()
    const test = await testRender(
      () =>
        mountImageReport(
          sampleTable,
          async file => file,
          finish,
          imageCommand,
          {},
          async () => undefined,
          undefined,
          async () => sampleTable,
        ),
      { width: 100, height: 36, kittyKeyboard: true },
    )
    onTestFinished(() => test.dispose())
    test.renderer.emit('theme_mode', theme)
    await test.flush()
    const frame = () =>
      test
        .captureCharFrame()
        .split('\n')
        .map(line => line.slice(1, -1).trimEnd())
    const lines = frame()
    const headings = await page.locator('#headings').innerText()
    const rows = await page.getByRole('option').allTextContents()
    expect(rows).toHaveLength(sampleImages.length)
    expect(test.captureCharFrame().split('\n')[0]?.trim()).toBe(
      await page.locator('.header-command').innerText(),
    )
    expect(lines[1]).toContain(await page.locator('legend').innerText())
    expect(await page.title()).toBe('Socket Optimize Images')
    expect(
      await page.getByRole('img', { name: 'Socket logo' }).isVisible(),
    ).toBe(true)
    const headingLine = lines.findIndex(line => line.includes(headings))
    const allLine = lines.findIndex(line => line.includes('all images (7) 💾'))
    expect(allLine).toBeGreaterThan(headingLine + rows.length)
    expect(lines[allLine]).toContain('csv 💾')
    const second = headingLine + 2
    expect(lines.slice(headingLine, headingLine + 1 + rows.length)).toEqual([
      '    ' + headings,
      ...rows.map((row, index) => (index === 0 ? '  • ' : '    ') + row),
    ])
    const cells = await page.locator('#image-table').evaluate(grid => {
      const [heading, row] = grid.querySelectorAll('#headings, [role=option]')
      return [heading!, row!].map(
        node =>
          node.getBoundingClientRect().x +
          parseFloat(getComputedStyle(node).paddingLeft),
      )
    })
    expect(cells[0]).toBeCloseTo(cells[1]!)
    const compareDetails = async () => {
      await test.flush()
      const text = test.captureCharFrame()
      const details = (await page.locator('#detail').innerText()).split('\n')
      expect(details).toHaveLength(3)
      const lines = text.split('\n')
      const start = lines.findIndex(line => line.includes(details[0]!))
      expect(start).toBeGreaterThanOrEqual(0)
      expect(lines[start + 1]?.replaceAll('\u00a0', ' ')).toContain(
        details[1]!.replaceAll('\u00a0', ' '),
      )
      expect(lines[start + 2]).toContain(details[2])
      const groups = await page.locator('.keys > span').allTextContents()
      expect(text).toContain(groups.join('   '))
    }
    await compareDetails()
    const mint = await page
      .locator('kbd')
      .first()
      .evaluate(el => getComputedStyle(el).color)
    const labels = await page.locator('#headings button').evaluateAll(nodes =>
      nodes.map(node => {
        const style = getComputedStyle(node)
        return {
          text: node.textContent!,
          color: style.color,
          line: style.textDecorationLine,
        }
      }),
    )
    expect(new Set(labels.map(label => label.color)).size).toBe(2)
    const accent = await page
      .locator('#image-preview-title')
      .evaluate(node => getComputedStyle(node).color)
    for (const label of labels) {
      const span = test
        .captureSpans()
        .lines[headingLine]!.spans.find(item => item.text.includes(label.text))!
      expect(label.line).toBe('underline')
      expect(label.color === accent).toBe(label.text === 'After ↑')
      expect(rgb(span.fg.toInts())).toBe(label.color)
    }
    async function hoverHeader(name: string) {
      const header = page.locator('#headings').getByText(name, { exact: true })
      await header.hover()
      await test.mockMouse.moveTo(
        test.captureCharFrame().split('\n')[headingLine]!.indexOf(name),
        headingLine,
      )
      await test.flush()
      const span = test
        .captureSpans()
        .lines[headingLine]!.spans.find(item => item.text.includes(name))
      expect(rgb(span!.fg.toInts())).toBe(mint)
      expect(await header.evaluate(el => getComputedStyle(el).color)).toBe(mint)
    }
    await hoverHeader('Before')
    await hoverHeader('After ↑')
    await hoverHeader('Savings')
    await hoverHeader('Status')
    await hoverHeader('File')
    await page.getByRole('option').nth(1).hover()
    await test.mockMouse.moveTo(8, second)
    await test.flush()
    expect(
      test
        .captureSpans()
        .lines[headingLine]!.spans.some(item => rgb(item.fg.toInts()) === mint),
    ).toBe(false)
    const hover = test
      .captureSpans()
      .lines[second]!.spans.find(item => item.text.includes('•'))
    expect(
      await page
        .getByRole('option')
        .nth(1)
        .evaluate(el => [
          getComputedStyle(el).color,
          getComputedStyle(el).backgroundColor,
        ]),
    ).toEqual([rgb(hover!.fg.toInts()), rgb(hover!.bg.toInts())])
    // Freeze the browser's 500 ms flash while collecting both views.
    await page.clock.install({ time: new Date(0) })
    await page.clock.pauseAt(new Date(1000))
    await page.keyboard.press('ArrowDown')
    test.mockInput.pressKey('ARROW_DOWN')
    await test.flush()
    const key = test
      .captureSpans()
      .lines.flatMap(line => line.spans)
      .find(item => item.text === '↓')
    await compareDetails()
    expect(
      await page
        .locator('kbd[data-pressed]')
        .evaluate(el => getComputedStyle(el).color),
    ).toBe(rgb(key!.fg.toInts()))
    const selected = page.getByRole('option', { selected: true })
    const text = await selected.innerText()
    expect(text).toBe(rows[1])
    const span = test
      .captureSpans()
      .lines[second]!.spans.find(item =>
        item.text.includes('SVG/socket-shield-black.svg'),
      )
    expect(
      await selected.evaluate(el => [
        getComputedStyle(el).color,
        getComputedStyle(el).backgroundColor,
      ]),
    ).toEqual([rgb(span!.fg.toInts()), rgb(span!.bg.toInts())])
    const picker = await mockNativePicker()
    await page.locator('body').evaluate(node => {
      node.dataset.cancel = 'true'
    })
    await page.keyboard.press('ControlOrMeta+s')
    test.mockInput.pressKey(
      's',
      process.platform === 'darwin' ? { super: true } : { ctrl: true },
    )
    await test.flush()
    expect(picker).toHaveBeenCalledWith(test.renderer, 'images.csv')
    expect(await page.locator('body').getAttribute('data-picked')).toBe(
      'images.csv',
    )
    expect(await page.getByRole('textbox').count()).toBe(0)
    expect(await page.locator('#save-all').isVisible()).toBe(true)
    await compareDetails()
    await page.locator('#theme-toggle').click()
    test.renderer.emit('theme_mode', theme === 'dark' ? 'light' : 'dark')
    const hint = (await page.locator('.keys > span').allTextContents()).join(
      '   ',
    )
    await expect
      .poll(async () => {
        await test.flush()
        return test.captureCharFrame()
      })
      .toContain(hint)
    await compareDetails()
    const repainted = test
      .captureSpans()
      .lines[second]!.spans.find(item =>
        item.text.includes('SVG/socket-shield-black.svg'),
      )
    expect(await selected.innerText()).toBe(text)
    expect(await selected.evaluate(el => getComputedStyle(el).color)).toBe(
      rgb(repainted!.fg.toInts()),
    )
    expect(repainted!.fg.toInts()).not.toEqual(span!.fg.toInts())
    expect(finish).not.toHaveBeenCalled()
    expect(test.captureCharFrame()).toContain(
      await page.locator('#export').innerText(),
    )
  },
  60_000, // Includes Chromium startup and the native renderer.
)

it('keeps Save all, the headers and the preview in place when scrolling a long list', async () => {
  const page = await openReport('dark', '', buildImagePreview())
  const grid = page.locator('#grid')
  const all = page.locator('#save-all')
  const headings = page.locator('#headings')
  const preview = page.locator('#image-preview')
  const rows = page.getByRole('option')
  expect(await rows.count()).toBe(scrollImages.length)
  const button = await all.boundingBox()
  const header = await headings.boundingBox()
  const panel = await preview.boundingBox()
  const csv = await page.locator('#export').boundingBox()
  expect(button!.y).toBeCloseTo(csv!.y, 1)
  expect(button!.x + button!.width).toBeLessThan(csv!.x)
  expect(await all.innerText()).toBe('all images (42) 💾')
  const keys = await page.locator('.keys').boundingBox()
  const box = await grid.boundingBox()
  expect(keys!.y - box!.y - box!.height).toBeCloseTo(14, 1)
  expect(box!.y + box!.height).toBeCloseTo(panel!.y + panel!.height, 1)
  expect(
    await grid.evaluate(node => node.scrollHeight > node.clientHeight),
  ).toBe(true)
  await rows.last().click({ position: { x: 10, y: 8 } })
  expect(await grid.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
  expect(await all.boundingBox()).toEqual(button)
  expect(await headings.boundingBox()).toEqual(header)
  expect(await preview.boundingBox()).toEqual(panel)
  expect(await page.locator('#detail').innerText()).toContain(
    imageTable(scrollImages, false, 'logos', 'interactive')
      .sorted(defaultImageSort)
      .file(scrollImages.length - 1)!,
  )
  await page.locator('body').evaluate(node => {
    node.dataset.cancel = 'true'
  })
  await all.click()
  expect(await page.locator('body').getAttribute('data-picked')).toBe('folder')
  expect(await all.innerText()).toContain('42')
  await page.keyboard.press('ArrowDown')
  expect(await rows.first().getAttribute('aria-selected')).toBe('true')
  await expect.poll(() => grid.evaluate(node => node.scrollTop)).toBe(0)
  await page.setViewportSize({ width: 535, height: 800 })
  await expect
    .poll(() =>
      page.locator('#save-all, #export').evaluateAll(([save, csv]) => {
        const button = save!.getBoundingClientRect()
        return (
          button.bottom <= globalThis.innerHeight &&
          button.y === csv!.getBoundingClientRect().y
        )
      }),
    )
    .toBe(true)
}, 20_000)

it.skipIf(!isBuiltin('node:ffi'))(
  'keeps Save all next to CSV on the last page of the native list',
  async () => {
    const { testRender } = await import('@opentui/solid')
    const { mountImageReport } = await import('../../../../src/sea/opentui.mts')
    const table = imageTable(scrollImages, false, 'logos', 'interactive')
    const test = await testRender(
      () =>
        mountImageReport(
          table,
          async file => file,
          vi.fn(),
          imageCommand,
          {},
          async () => undefined,
          undefined,
          async () => table,
        ),
      { width: 132, height: 32, kittyKeyboard: true },
    )
    onTestFinished(() => test.dispose())
    await test.flush()
    const before = test.captureCharFrame().split('\n')
    const all = before.findIndex(line => line.includes('all images (42) 💾'))
    const header = before.findIndex(line => line.includes('Savings'))
    expect(header).toBeGreaterThan(0)
    expect(all).toBeGreaterThan(header)
    expect(before[all]).toContain('csv 💾')
    const last = table
      .sorted(defaultImageSort)
      .rows.at(-1)!
      .at(-1)!
      .slice(0, 16)
    expect(before.join('\n')).not.toContain(last)
    test.mockInput.pressKey('ARROW_UP')
    await test.flush()
    const after = test.captureCharFrame().split('\n')
    expect(after[all]).toContain('all images (42) 💾')
    expect(after[header]).toContain('Savings')
    expect(after.join('\n')).toContain(last)
    const picker = await mockNativePicker()
    await test.mockMouse.click(after[all]!.indexOf('all images'), all)
    await test.flush()
    expect(picker).toHaveBeenCalledWith(test.renderer)
    expect(test.captureCharFrame()).toContain('all images (42)')
  },
)

it('shows the active sort, saves eligible rows in place and updates the CSV', async () => {
  const page = await openReport('dark')
  const headings = page.locator('#headings')
  const detail = page.locator('#detail')
  const selected = page.getByRole('option', { selected: true })
  await page.setViewportSize({ width: 1728, height: 839 })
  expect(await headings.innerText()).toMatch(/After ↑ +Savings +Status +File$/u)
  expect(await headings.innerText()).not.toContain('?')
  const centers = await page
    .locator('#headings button:nth-child(4), [data-status]')
    .evaluateAll(nodes =>
      nodes.map(node => {
        const { width, x } = node.getBoundingClientRect()
        return x + width / 2
      }),
    )
  expect(centers).toHaveLength(sampleImages.length + 1)
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(0.5)
  const save = selected.locator('button')
  expect(await save.innerText()).toBe('💾')
  expect(await save.getAttribute('title')).toBe('Save')
  expect(await save.getAttribute('aria-label')).toBe('Save')
  async function checkRow(name: string, action: string) {
    await page
      .getByRole('option', { name: new RegExp(name, 'i') })
      .first()
      .click({ position: { x: 8, y: 8 } })
    expect(await detail.innerText()).toContain(action)
    if (name === 'skipped' || name === 'error') {
      const dialog = page.getByRole('dialog')
      expect(await dialog.isVisible()).toBe(false)
      await selected.locator('button').click()
      expect(await dialog.innerText()).toContain(action)
      await page.keyboard.press('Escape')
      expect(await dialog.isVisible()).toBe(false)
    }
  }
  await checkRow('unchanged', 'No smaller verified file.')
  await checkRow('skipped', 'fonts in SVG text')
  await checkRow('error', 'SVG pixels changed')
  await checkRow('PNG/socket-logo-black', 'passed the pixel check')
  const file = (await detail.innerText()).split('\n')[0]
  const csv = async () =>
    decodeURIComponent(
      (await page.locator('#download').getAttribute('href'))!.split(',')[1]!,
    )
  const all = page.locator('#save-all')
  expect(await all.innerText()).toBe('all images (7) 💾')
  await page.locator('body').evaluate(node => {
    node.dataset.cancel = 'true'
  })
  await all.click()
  expect(await csv()).toBe(imageCsv(sampleImages))
  await page.locator('body').evaluate(node => {
    delete node.dataset.cancel
  })
  const grid = page.locator('#image-rows')
  const bounds = await grid.boundingBox()
  await page.keyboard.press('s')
  expect(await page.locator('.chrome [role="status"]').innerText()).toBe(
    'Mockup only. No images were written.',
  )
  expect(await grid.boundingBox()).toEqual(bounds)
  expect(await selected.innerText()).toContain('✓')
  expect(await detail.innerText()).toContain(file)
  expect(await detail.innerText()).toContain('Saved the smaller image')
  expect(await page.locator('.header-command b').innerText()).toBe(imageCommand)
  expect(await page.locator('legend').innerText()).toContain('99.83 kB saved')
  expect(await page.locator('[data-image-action="save"]').count()).toBe(0)
  expect(await all.isVisible()).toBe(false)
  expect(await csv()).toBe(imageCsv(appliedImages))
  const link = page.locator('#export')
  await link.hover()
  expect(
    await link.evaluate(el => getComputedStyle(el).textDecorationStyle),
  ).toBe('dotted')
  await link.click()
  expect(await page.locator('body').getAttribute('data-csv')).toBe(
    imageCsv(appliedImages),
  )
  await page.setViewportSize({ width: 1360, height: 660 })
  expect(await detail.innerText()).toContain('Saved the smaller image')
  await page.setViewportSize({ width: 390, height: 745 })
  await expect
    .poll(() => page.locator('#headings').innerText())
    .toMatch(/^ *After ↑ +Status +File$/u)
  expect(await selected.innerText()).toContain('PNG/socket-logo-black.png')
  expect(await detail.innerText()).toContain('268.57')
  expect(await detail.innerText()).toContain('Saved the smaller image')
}, 20_000)

it('sorts sizes and savings without moving the preview or saving the wrong image', async () => {
  const page = await openReport('dark')
  const first = page.getByRole('option').first()
  const selected = page.getByRole('option', { selected: true })
  const headings = page.locator('#headings button')
  const detail = await page.locator('#detail').innerText()
  expect(await headings.nth(1).innerText()).toBe('After ↑')
  expect(await headings.nth(1).getAttribute('title')).toBe('Ascending ↑')
  expect(await first.innerText()).toContain('1.22 kB')
  expect(detail).toContain('socket-shield-cream.svg')
  await headings.nth(1).click()
  expect(await headings.nth(1).innerText()).toBe('After ↓')
  expect(await headings.nth(1).getAttribute('title')).toBe('Descending ↓')
  expect(await first.innerText()).toContain('302.35 kB')
  await page.locator('body').evaluate(node => {
    node.dataset.cancel = 'true'
  })
  await page.keyboard.press('Enter')
  await page.locator('body').evaluate(node => {
    delete node.dataset.cancel
  })
  await headings.nth(0).click()
  expect(await headings.nth(0).innerText()).toBe('Before ↓')
  expect(await first.innerText()).toContain('307.72 kB')
  expect(await page.locator('#image-action').isVisible()).toBe(false)
  await headings.nth(1).click()
  expect(await headings.nth(1).innerText()).toBe('After ↓')
  expect(await first.innerText()).toContain('302.35 kB')
  await headings.nth(1).click()
  expect(await headings.nth(1).innerText()).toBe('After ↑')
  expect(await first.innerText()).toContain('1.22 kB')
  await headings.nth(2).click({ modifiers: ['Control'] })
  expect(await headings.nth(2).innerText()).toBe('Savings ↓')
  expect(await headings.nth(1).innerText()).toBe('After')
  expect(await headings.nth(3).innerText()).toBe('Status')
  expect(await first.innerText()).toContain('21.0%')
  expect(await page.locator('#detail').innerText()).toBe(detail)
  expect(await selected.innerText()).toContain('SVG/socket-shield-cream.svg')
  await first.locator('button').click()
  expect(
    await page.locator('#image-preview img:visible').getAttribute('alt'),
  ).toContain('socket-shield-color.png')
  expect(await first.innerText()).toContain('✓')
  await headings.nth(2).click()
  expect(await headings.nth(2).innerText()).toBe('Savings ↑')
  expect(await first.innerText()).toContain('0.0%')
  expect(await selected.innerText()).toContain('socket-shield-color.png')
  await headings.last().click()
  expect(await headings.allTextContents()).toEqual([
    'Before',
    'After',
    'Savings',
    'Status',
    'File ↑',
  ])
  expect(await first.innerText()).toContain('PNG/socket-logo-black.png')
  expect(await first.innerText()).toContain('💾')
  expect(await selected.innerText()).toContain('✓')
}, 20_000)

it('moves the arrow to Status and follows a saved image to its new group', async () => {
  const page = await openReport('dark')
  const headings = page.locator('#headings button')
  const selected = page.getByRole('option', { selected: true })
  const statuses = () => page.locator('#list [data-status]').allTextContents()
  const ascending = [...Array(7).fill('💾'), '⏭', '-', '✖']
  expect(await headings.nth(3).innerText()).toBe('Status')
  await headings.nth(3).click()
  expect(await headings.nth(3).innerText()).toBe('Status ↑')
  expect(await statuses()).toEqual(ascending)
  await headings.nth(3).click()
  expect(await headings.nth(3).innerText()).toBe('Status ↓')
  expect(await headings.nth(1).innerText()).toBe('After')
  expect(await statuses()).toEqual(['✖', '-', '⏭', ...Array(7).fill('💾')])
  await headings.nth(3).click()
  expect(await headings.nth(3).innerText()).toBe('Status ↑')
  await selected.locator('button').click()
  expect(await selected.innerText()).toContain('✓')
  expect(await selected.innerText()).toContain('SVG/socket-shield-cream.svg')
  expect(await statuses()).toEqual([...Array(6).fill('💾'), '✓', '⏭', '-', '✖'])
  await headings.first().click()
  await page.setViewportSize({ width: 390, height: 745 })
  await expect
    .poll(() => page.locator('#headings').innerText())
    .toMatch(/^ *Before ↓ +Status +File$/u)
}, 20_000)

it('cancels the picker, saves one image and rechecks skipped files', async () => {
  const page = await openReport('light')
  const action = page.locator('#image-action')
  const selected = page.getByRole('option', { selected: true })
  await page.locator('body').evaluate(node => {
    node.dataset.cancel = 'true'
  })
  await selected.locator('button').click()
  expect(await page.locator('body').getAttribute('data-picked')).toBe('folder')
  expect(await selected.innerText()).toContain('💾')
  expect(await action.isVisible()).toBe(false)
  await page.locator('body').evaluate(node => {
    delete node.dataset.cancel
  })
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  expect(await selected.innerText()).toContain('✓')
  expect(await action.isVisible()).toBe(false)
  expect(await page.locator('legend').innerText()).toContain('left to save')
  const csv = decodeURIComponent(
    (await page.locator('#download').getAttribute('href'))!.split(',')[1]!,
  )
  expect(csv).toBe(
    imageCsv(
      sampleImages.map((row, index) =>
        index === sortedTable.order[2] ? { ...row, status: 'saved' } : row,
      ),
    ),
  )
  await page
    .getByRole('option', { name: /skipped/ })
    .click({ position: { x: 10, y: 8 } })
  expect(await page.locator('.keys').innerText()).toContain('Recheck')
  const skipped = selected.locator('[data-status="skipped"]')
  const dialog = page.getByRole('dialog', { name: 'skipped' })
  expect(await dialog.isVisible()).toBe(false)
  expect(await skipped.evaluate(node => getComputedStyle(node).color)).toBe(
    'rgb(255, 163, 92)',
  )
  async function checkReason(modifier?: 'Control' | 'Meta') {
    await skipped.click({ modifiers: modifier ? [modifier] : [] })
    expect(await dialog.innerText()).toBe(
      'Socket can’t check fonts in SVG text.',
    )
    await page.keyboard.press('Escape')
    expect(await dialog.isVisible()).toBe(false)
  }
  await checkReason()
  await checkReason('Control')
  await checkReason('Meta')
  await page.keyboard.press('Enter')
  await expect.poll(() => action.innerText()).toContain('Rechecked')
  expect(await selected.innerText()).toContain('⏭')
  const error = page.locator('[data-status="error"]')
  await page
    .getByRole('option', { name: /error/ })
    .click({ position: { x: 10, y: 8 } })
  expect(await page.getByRole('dialog').isVisible()).toBe(false)
  await error.click()
  const failure = page.getByRole('dialog', { name: 'error' })
  expect(await failure.innerText()).toBe(
    'SVG pixels changed at 2×. Kept the original.',
  )
  await failure.click()
  expect(await failure.isVisible()).toBe(false)
  await page.locator('[data-status="unchanged"]').click()
  expect(await action.isVisible()).toBe(false)
}, 20_000)

it('anchors the reason to its icon at either edge of a scrolling list', async () => {
  const page = await openReport('dark', '', buildImagePreview())
  const grid = page.locator('#grid')
  const dialog = page.getByRole('dialog')
  const error = page.locator('[data-status="error"]').first()
  await error.click()
  const top = (await error.boundingBox())!
  const popup = (await dialog.boundingBox())!
  expect(popup.y).toBeCloseTo(top.y + top.height, 0)
  expect(popup.x + popup.width / 2).toBeCloseTo(top.x + top.width / 2, 0)
  await grid.evaluate(node => {
    node.scrollTop = node.scrollHeight
  })
  await dialog.waitFor({ state: 'hidden' })
  const skip = page.locator('[data-status="skipped"]').last()
  await skip.evaluate(node => node.scrollIntoView({ block: 'end' }))
  await skip.click()
  const bottom = (await skip.boundingBox())!
  const above = (await dialog.boundingBox())!
  expect(above.y + above.height).toBeCloseTo(bottom.y, 0)
  expect(above.x + above.width / 2).toBeCloseTo(bottom.x + bottom.width / 2, 0)
  await page.setViewportSize({ width: 495, height: 800 })
  await skip.click()
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox()
      const bounds = (await grid.boundingBox())!
      return (
        box &&
        box.x >= bounds.x &&
        box.x + box.width <= bounds.x + bounds.width + 1
      )
    })
    .toBe(true)
})

it('writes the CLI CSV to the chosen file and reopens after quit', async () => {
  const page = await openReport('dark')
  await page.getByRole('button', { name: 'Export CSV' }).press('Enter')
  const body = page.locator('body')
  expect(await body.getAttribute('data-picked')).toBe('images.csv')
  expect(await body.getAttribute('data-csv')).toBe(imageCsv(sampleImages))
  expect(await body.getAttribute('data-closed')).toBe('true')
  expect(await page.locator('#hint').innerText()).toBe('Saved sales q.csv')
  await page.keyboard.press('q')
  expect(await page.locator('#view').isVisible()).toBe(false)
  await page.locator('#again').click()
  expect(await page.locator('#view').isVisible()).toBe(true)
}, 20_000)

it('closes the preview menu without quitting the report after the CSV picker closes', async () => {
  const help = { path: '/help', title: 'socket --help', file: 'help.html' }
  const header = {
    path: '/designer/header.html',
    title: 'Header',
    file: 'header.html',
  }
  const current = reportPage('build', 'optimize', '--images')
  const page = await openReport(
    'light',
    previewMenu([help, current], [header], current),
  )
  await page.setViewportSize({ width: 360, height: 640 })
  const button = page.getByRole('button', { name: 'Preview menu' })
  const nav = page.getByRole('navigation')
  expect(await nav.isVisible()).toBe(false)
  await page.keyboard.press('ControlOrMeta+s')
  await button.click()
  await page.locator('nav [aria-current]:focus').waitFor()
  expect(await page.locator('nav a:focus').getAttribute('href')).toBe(
    '/preview/command/optimize/images.html',
  )
  const commands = nav.getByRole('group', { name: 'Mockups', exact: true })
  const designers = nav.getByRole('group', { name: 'Designers' })
  const flag = commands.getByRole('link', { name: '--images' })
  expect(await flag.isVisible()).toBe(true)
  expect(await designers.getByRole('link').innerText()).toBe('Header')
  await page.keyboard.press('ArrowLeft')
  expect(await flag.isVisible()).toBe(false)
  expect(await nav.locator('summary:focus').innerText()).toBe('socket optimize')
  await page.keyboard.press('ArrowDown')
  expect(await nav.locator('a:focus').innerText()).toBe('Header')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowRight')
  expect(await nav.locator('a:focus').innerText()).toBe('--images')
  await page.keyboard.press('Home')
  expect(await nav.locator('a:focus').innerText()).toBe('Header')
  await page.keyboard.press('ArrowDown')
  expect(await nav.locator('a:focus').innerText()).toBe('socket --help')
  await commands.locator('summary').click()
  await page.keyboard.press('Escape')
  await nav.waitFor({ state: 'hidden' })
  expect(await page.locator('#hint').innerText()).toBe('Saved sales q.csv')
  await button.click()
  await nav.locator('[aria-current]:focus').waitFor()
  await page.mouse.click(335, 360)
  expect(await nav.isVisible()).toBe(false)
  expect(await page.locator('#view').isVisible()).toBe(true)
}, 15000)

it('flashes the matching zoom button and footer key until a limit is reached', async () => {
  const page = await openReport('dark')
  await page.clock.install({ time: new Date(0) })
  await page.clock.pauseAt(new Date(1000))
  const minus = page.locator('#image-zoom-out')
  const plus = page.locator('#image-zoom-in')
  const pressed = page.locator('.image-preview-zoom [data-pressed]')
  async function checkLimit(button: typeof plus, key: string) {
    const border = () =>
      button.evaluate(node => getComputedStyle(node).borderColor)
    const idle = await border()
    const before = await page.locator('#image-preview-size').innerText()
    await page.keyboard.press(key)
    expect(await border()).not.toBe(idle)
    expect(await pressed.count()).toBe(0)
    await page.clock.runFor(250)
    expect(await border()).toBe(idle)
    const box = (await button.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    expect(await border()).not.toBe(idle)
    expect(await button.isDisabled()).toBe(true)
    expect(await page.locator('#image-preview-size').innerText()).toBe(before)
    await page.clock.runFor(250)
    expect(await border()).toBe(idle)
  }
  await checkLimit(plus, '+')
  await page.keyboard.press('-')
  expect(await pressed.innerText()).toBe('−')
  expect(await minus.evaluate(node => getComputedStyle(node).color)).toBe(
    await page
      .locator('kbd[data-pressed]')
      .evaluate(node => getComputedStyle(node).color),
  )
  await page.keyboard.press('-')
  await page.keyboard.press('+')
  expect(await pressed.innerText()).toBe('+')
  await page.clock.runFor(500)
  expect(await pressed.count()).toBe(0)
  await page.keyboard.press('+')
  expect(await plus.isDisabled()).toBe(true)
  expect(await pressed.count()).toBe(0)
  await page.keyboard.press('-')
  await page.keyboard.press('-')
  await page.keyboard.press('-')
  expect(await minus.isDisabled()).toBe(true)
  expect(await pressed.count()).toBe(0)
  await checkLimit(minus, '-')
})

it('previews the clicked file on the right and follows the keyboard', async () => {
  const page = await openReport('dark')
  const images = page.locator('#image-preview img:visible')
  const rows = page.getByRole('option')
  const first = await images.getAttribute('src')
  const gutter = await page.locator('#grid').evaluate(grid => {
    const row = grid.querySelector('[role="option"]')!
    return (
      grid.getBoundingClientRect().left +
      grid.clientWidth -
      row.getBoundingClientRect().right
    )
  })
  expect(gutter).toBeGreaterThan(0)
  expect(await images.evaluate(el => Reflect.get(el, 'naturalWidth') > 0)).toBe(
    true,
  )
  expect((await images.boundingBox())!.x).toBeGreaterThan(
    (await page.locator('#grid').boundingBox())!.x,
  )
  await rows.nth(4).click({ position: { x: 10, y: 8 } })
  expect(await images.getAttribute('src')).not.toBe(first)
  expect(await images.getAttribute('alt')).toContain(
    'socket-logo-color-on-dark',
  )
  expect(await page.locator('#detail').innerText()).not.toContain(
    'changed pixels',
  )
  await page.keyboard.press('ArrowUp')
  expect(await images.getAttribute('alt')).toContain('socket-logo-cream')

  await rows
    .filter({ hasText: 'PNG/socket-shield-cream.png' })
    .click({ position: { x: 8, y: 8 } })
  const size = page.locator('#image-preview-size')
  await expect.poll(() => size.innerText()).toBe('24 × 30 px · 100% fit')
  const mat = (await page.locator('#image-preview-art').boundingBox())!
  const detail = (await page.locator('#detail').boundingBox())!
  expect(detail.y).toBeGreaterThanOrEqual(mat.y + mat.height)
  expect(await page.getByText('Details', { exact: true }).count()).toBe(0)
  const fit = (await images.boundingBox())!
  expect(fit.height).toBeLessThan(mat.height)
  expect(fit.y + fit.height / 2).toBeCloseTo(mat.y + mat.height / 2)
  // A click on the mat moves focus to the body. Hotkeys must still work.
  await page.locator('#image-preview-art').click()
  await page.keyboard.press('NumpadSubtract')
  expect(await size.innerText()).toContain('75% fit')
  await page.keyboard.press('Shift+=')
  expect(await size.innerText()).toContain('100% fit')
  await page.locator('#image-preview-art').click()
  await page.keyboard.press('ArrowDown')
  expect(await images.getAttribute('alt')).toContain('socket-shield-color')
  await page.keyboard.press('ArrowUp')
  const minus = page.getByRole('button', { name: 'Zoom out' })
  const plus = page.getByRole('button', { name: 'Zoom in' })
  expect(await plus.isDisabled()).toBe(true)
  await minus.click()
  await page.keyboard.press('-')
  await page.keyboard.press('-')
  await page.keyboard.press('-')
  expect(await size.innerText()).toContain('25% fit')
  expect(await minus.isDisabled()).toBe(true)
  const small = (await images.boundingBox())!
  expect(small.height).toBeCloseTo(fit.height * 0.25)
  expect(small.y + small.height / 2).toBeCloseTo(mat.y + mat.height / 2)
  // Reaching a zoom limit disables that button. Keep the keys working.
  await page.keyboard.press('+')
  expect(await size.innerText()).toContain('50% fit')
  await plus.click()
  expect(await size.innerText()).toContain('75% fit')
}, 20_000)

it.skipIf(!isBuiltin('node:ffi'))(
  'draws the selected image in the native report',
  async () => {
    const { testRender } = await import('@opentui/solid')
    const { mountImageReport } = await import('../../../../src/sea/opentui.mts')
    const source = vi.fn(
      async (file: string) =>
        await imageThumbnail(await sampleImageSource(file)),
    )
    const test = await testRender(
      () =>
        mountImageReport(
          sampleTable,
          async file => file,
          vi.fn(),
          imageCommand,
          {},
          source,
        ),
      { width: 132, height: 24, kittyKeyboard: true },
    )
    onTestFinished(() => test.dispose())
    await expect
      .poll(async () => {
        await test.flush()
        return test.captureCharFrame()
      })
      .toContain('▀')
    const file = sortedTable.rows[2]!.at(-1)!
    const row = test
      .captureCharFrame()
      .split('\n')
      .findIndex(line => line.includes(file))
    expect(row).toBeGreaterThan(0)
    await test.mockMouse.click(8, row)
    await expect.poll(() => source.mock.lastCall?.[0]).toBe(sortedTable.file(2))
    test.mockInput.pressKey('-', { super: true })
    await test.flush()
    expect(test.captureCharFrame()).toContain('101 × 32 px · 100% fit')
    test.mockInput.pressKey('-')
    await expect
      .poll(async () => {
        await test.flush()
        return test.captureCharFrame()
      })
      .toContain('101 × 32 px · 75% fit')
    const frame = test.captureCharFrame()
    const zoomLine = frame
      .split('\n')
      .findIndex(line => line.includes('Image preview'))
    const buttonColor = (name: string) =>
      rgb(
        test
          .captureSpans()
          .lines[zoomLine]!.spans.find(item => item.text.includes(name))!
          .fg.toInts(),
      )
    const accent = buttonColor('Image preview')
    expect(buttonColor('−')).toBe(accent)
    expect(buttonColor('+')).not.toBe(accent)
    test.mockInput.pressKey('-')
    test.mockInput.pressKey('+')
    await test.flush()
    expect(buttonColor('+')).toBe(accent)
    expect(buttonColor('−')).not.toBe(accent)
    await test.mockMouse.click(
      frame.split('\n')[zoomLine]!.lastIndexOf('+'),
      zoomLine,
    )
    await test.flush()
    expect(test.captureCharFrame()).toContain('100% fit')
    expect(buttonColor('+')).not.toBe(accent)
    const idle = buttonColor('+')
    await test.mockMouse.click(
      frame.split('\n')[zoomLine]!.lastIndexOf('+'),
      zoomLine,
    )
    await test.flush()
    expect(test.captureCharFrame()).toContain('[+]')
    expect(buttonColor('+')).not.toBe(idle)
    expect(buttonColor('+')).not.toBe(accent)
    await expect
      .poll(async () => {
        await test.flush()
        return buttonColor('+')
      })
      .toBe(idle)
    test.mockInput.pressKey('+')
    await test.flush()
    expect(test.captureCharFrame()).toContain('[+]')
    expect(test.captureCharFrame()).toContain('100% fit')
    expect(frame).not.toContain('Details')
    expect(frame.indexOf('logos/SVG/')).toBeGreaterThan(frame.lastIndexOf('▀'))
    const scrollbarColors = () =>
      test
        .captureSpans()
        .lines.flatMap(line =>
          line.spans.flatMap(span => [
            rgb(span.fg.toInts()),
            rgb(span.bg.toInts()),
          ]),
        )
    expect(scrollbarColors()).not.toContain('rgb(154, 158, 163)')
    test.resize(132, 36)
    await test.flush()
    expect(test.captureCharFrame()).toContain('After ↑')
    expect(test.captureCharFrame()).not.toContain('Status ?')
    test.resize(80, 24)
    await test.flush()
    test.mockInput.pressKey('ARROW_UP')
    test.mockInput.pressKey('ARROW_UP')
    test.mockInput.pressKey('ARROW_UP')
    await expect
      .poll(async () => {
        await test.flush()
        return test.captureCharFrame()
      })
      .toContain('No smaller verified file.')
    test.resize(48, 32)
    await expect
      .poll(async () => {
        await test.flush()
        return test.captureCharFrame()
      })
      .toMatch(/302\.35 kB +- +PNG\/socket-logo-colo/u)
    expect(test.captureCharFrame()).toContain(
      'logos/PNG/socket-logo-color-on-light.png',
    )
    expect(test.captureCharFrame()).toContain('No smaller verified file.')
    test.resize(132, 13)
    await expect
      .poll(async () => {
        await test.flush()
        return scrollbarColors()
      })
      .toContain('rgb(154, 158, 163)')
    expect(scrollbarColors()).toContain('rgb(37, 37, 39)')
  },
  20_000,
)

it.skipIf(!isBuiltin('node:ffi'))(
  'allows a native save only after choosing a folder and rechecks only the selected row',
  async () => {
    const { testRender } = await import('@opentui/solid')
    const { mountImageReport } = await import('../../../../src/sea/opentui.mts')
    const finish = vi.fn()
    const picker = await mockNativePicker()
    picker.mockResolvedValueOnce(undefined).mockResolvedValue('/tmp/output')
    const thumbnail = vi.fn(async () => undefined)
    const session = sampleImageSession()
    const update = vi.fn(session.update)
    const test = await testRender(
      () =>
        mountImageReport(
          sampleTable,
          async file => file,
          finish,
          imageCommand,
          {},
          thumbnail,
          undefined,
          update,
        ),
      { width: 132, height: 32, kittyKeyboard: true },
    )
    onTestFinished(() => test.dispose())
    async function frame() {
      await test.flush()
      return test.captureCharFrame()
    }
    await expect.poll(frame).toContain('all images (7) 💾')
    const before = (await frame()).split('\n')
    const heading = before.findIndex(line => line.includes('Savings'))
    const first = heading + 1
    const status = before[heading]!.indexOf('Status')
    expect(status).toBeGreaterThan(0)
    expect(before[heading]).not.toMatch(/Status [↑↓]/u)
    await test.mockMouse.click(status, heading)
    await expect.poll(frame).toContain('Status ↑')
    expect((await frame()).split('\n')[first]).toContain('💾')
    await test.mockMouse.click(status, heading)
    await expect.poll(frame).toContain('Status ↓')
    expect((await frame()).split('\n')[first]).toContain('✖')
    const x = before[heading]!.indexOf('Savings')
    await test.mockMouse.moveTo(x, heading)
    await test.flush()
    await test.mockMouse.click(x, heading, 0, { modifiers: { ctrl: true } })
    await expect.poll(frame).toContain('Savings ↓')
    const sorted = (await frame()).split('\n')
    expect(sorted[heading]!.match(/[↑↓]/gu)).toEqual(['↓'])
    expect(sorted[first]).toContain('socket-shield-color.png')
    expect(
      sorted.find(line => line.includes('•') && line.includes('SVG/')),
    ).toContain('socket-shield-cream.svg')
    const disk = sorted[first]!.indexOf('💾')
    expect(disk).toBe(sorted[heading]!.indexOf('Status') + 2)
    await test.mockMouse.click(disk - 1, first)
    expect(picker).not.toHaveBeenCalled()
    await test.mockMouse.moveTo(disk, first)
    await expect.poll(frame).toContain('💾 Save')
    await test.mockMouse.moveTo(disk + 4, first)
    await expect.poll(frame).not.toContain('💾 Save')
    await test.mockMouse.click(disk, first)
    await test.flush()
    expect(picker).toHaveBeenCalledTimes(1)
    expect(finish).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    thumbnail.mockClear()
    test.mockInput.pressKey('RETURN')
    await expect.poll(frame).toContain('left to save')
    expect(update).toHaveBeenCalledWith(
      sampleImages.findIndex(image =>
        image.file.endsWith('socket-shield-color.png'),
      ),
      'save',
      '/tmp/output',
    )
    expect((await frame()).split('\n')[first]).toContain('✓')
    expect(thumbnail).not.toHaveBeenCalled()
    await test.mockMouse.click(x, heading)
    await expect.poll(frame).toContain('Savings ↑')
    const lines = test.captureCharFrame().split('\n')
    const row = lines.findIndex(
      line => line.includes('⏭') && line.includes('SVG/'),
    )
    expect(row).toBeGreaterThan(0)
    const error = lines.findIndex(
      line => line.includes('✖') && line.includes('SVG/'),
    )
    const popup = async () =>
      (await frame()).split('\n').map(line => line.split('│')[1] ?? '')
    await test.mockMouse.click(8, error)
    expect((await popup()).join('')).not.toContain('SVG pixels changed')
    await test.mockMouse.click(lines[error]!.indexOf('✖'), error)
    await expect
      .poll(async () => (await popup())[error + 1])
      .toContain('SVG pixels changed')
    expect(await frame()).toContain('SVG pixels changed')
    expect(update).toHaveBeenCalledTimes(1)
    test.mockInput.pressEscape()
    await expect
      .poll(async () => (await popup()).join(''))
      .not.toContain('SVG pixels changed')
    const skipped = lines[row]!.indexOf('⏭')
    expect(skipped).toBe(disk)
    expect(lines[error]!.indexOf('✖')).toBe(disk)
    await test.mockMouse.click(8, row)
    expect((await popup()).join('')).not.toContain('fonts in SVG text')
    await test.mockMouse.moveTo(skipped, row)
    await expect
      .poll(async () => (await frame()).split('\n')[row])
      .toContain('⏭ skip')
    await test.mockMouse.click(skipped, row)
    await expect
      .poll(frame)
      .toContain(process.platform === 'darwin' ? '↵ Recheck' : 'Enter Recheck')
    expect(update).toHaveBeenCalledTimes(1)
    await expect
      .poll(async () => (await popup())[row + 1])
      .toContain('fonts in SVG text')
    expect(await frame()).toContain('fonts in SVG text')
    expect(update).toHaveBeenCalledTimes(1)
    test.mockInput.pressEscape()
    await expect
      .poll(async () => (await popup()).join(''))
      .not.toContain('fonts in SVG text')
    thumbnail.mockClear()
    test.mockInput.pressKey('RETURN')
    await expect.poll(frame).toContain('Rechecked')
    expect(thumbnail).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledWith(
      sampleImages.findIndex(image => image.status === 'skipped'),
      'check',
      undefined,
    )
    test.mockInput.pressKey('s')
    await expect.poll(frame).toContain('99.83 kB saved')
    expect(await frame()).not.toContain('all images (')
    expect(imageCsv(session.rows)).toBe(imageCsv(appliedImages))
  },
  20_000,
)
