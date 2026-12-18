/// <reference lib="dom" />
/* global getComputedStyle */
import { readFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'

import { chromium } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'

import {
  buildImagePreview,
  imageCommand,
  sampleImageSource,
  sampleImages,
  sampleTable,
} from '../../../../scripts/refresh/header/image-preview.mts'
import {
  previewMenu,
  reportPage,
} from '../../../../scripts/refresh/header/serve-editor.mts'
import { imageThumbnail } from '../../../../src/commands/optimize/images/preview.mts'
import { imageCsv } from '../../../../src/commands/optimize/images/report.mts'

const html = buildImagePreview()
const rgb = (values: number[]) => 'rgb(' + values.slice(0, 3).join(', ') + ')'

async function openReport(colorScheme: 'dark' | 'light', menu = '') {
  const browser = await chromium.launch({ channel: 'chrome' })
  onTestFinished(() => browser.close())
  const page = await browser.newPage({
    colorScheme,
    reducedMotion: 'reduce',
    viewport: { width: 1360, height: 900 },
  })
  page.setDefaultTimeout(10_000)
  await page.setContent((await html).replace('<body>', () => '<body>' + menu))
  return page
}

it.skipIf(!isBuiltin('node:ffi')).each(['light', 'dark'] as const)(
  'matches the %s OpenTUI rows, selection, details and save prompt',
  async theme => {
    const { testRender } = await import('@opentui/solid')
    const { mountImageReport } = await import('../../../../src/sea/opentui.mts')
    const page = await openReport(theme)
    const finish = vi.fn()
    const test = await testRender(
      () =>
        mountImageReport(sampleTable, async file => file, finish, imageCommand),
      { width: 100, height: 24, kittyKeyboard: true },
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
    expect(rows).toHaveLength(14)
    expect(lines[0]).toContain(await page.locator('legend').innerText())
    expect(lines[1]?.trim()).toBe(
      await page.locator('.header-command').innerText(),
    )
    expect(await page.title()).toBe('Socket Optimize Images')
    expect(lines.slice(2, 3 + rows.length)).toEqual([
      '    ' + headings,
      ...rows.map((row, index) => (index === 0 ? '  • ' : '    ') + row),
    ])
    const cells = await page.locator('#grid').evaluate(grid => {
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
      expect(details).toHaveLength(2)
      const lines = text.split('\n')
      const start = lines.findIndex(line => line.includes(details[0]!))
      expect(start).toBeGreaterThanOrEqual(0)
      expect(lines[start + 1]?.replaceAll('\u00a0', ' ')).toContain(
        details[1]!.replaceAll('\u00a0', ' '),
      )
      const groups = await page.locator('.keys > span').allTextContents()
      expect(text).toContain(groups.join('   '))
    }
    await compareDetails()
    await page.getByRole('option').nth(1).hover()
    await test.mockMouse.moveTo(8, 4)
    await test.flush()
    const hover = test
      .captureSpans()
      .lines[4]!.spans.find(item => item.text.includes('•'))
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
      .lines[4]!.spans.find(item => item.text.includes(text))
    expect(
      await selected.evaluate(el => [
        getComputedStyle(el).color,
        getComputedStyle(el).backgroundColor,
      ]),
    ).toEqual([rgb(span!.fg.toInts()), rgb(span!.bg.toInts())])
    await page.keyboard.type(':save q one.csv')
    await test.mockInput.typeText(':save q one.csv', 0)
    await compareDetails()
    expect(test.captureCharFrame()).toContain(
      await page.getByRole('textbox').inputValue(),
    )
    // Changing theme must keep both the selected file and the unfinished path.
    await page.locator('#theme-toggle').click()
    test.renderer.emit('theme_mode', theme === 'dark' ? 'light' : 'dark')
    await compareDetails()
    const input = page.getByRole('textbox')
    expect(await input.inputValue()).toBe(':save q one.csv')
    const prompt = test
      .captureSpans()
      .lines.flatMap(line => line.spans)
      .find(item => item.text.includes(':save q'))
    expect(
      await input.evaluate(el => getComputedStyle(el).backgroundColor),
    ).toBe(rgb(prompt!.bg.toInts()))
    await page.keyboard.press('Escape')
    test.mockInput.pressEscape()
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
      .lines[4]!.spans.find(item => item.text.includes(text))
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

it('downloads the CLI CSV, retries a bad name, and reopens after quit', async () => {
  const page = await openReport('dark')
  await page.getByRole('button', { name: 'Export CSV' }).press('Enter')
  const input = page.getByRole('textbox')
  expect(await input.inputValue()).toBe(':save ')
  await input.press('Enter')
  expect(await page.locator('#hint').innerText()).toContain('file name')
  await input.fill(':save file.txt')
  await input.press('Enter')
  expect(await page.locator('#hint').innerText()).toContain('ending in .csv')
  await input.fill(':save ~/Downloads/q one.csv')
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    input.press('Enter'),
  ])
  expect(file.suggestedFilename()).toBe('q one.csv')
  expect(await readFile(await file.path(), 'utf8')).toBe(imageCsv(sampleImages))
  await page.keyboard.press('q')
  expect(await page.locator('#view').isVisible()).toBe(false)
  await page.locator('#again').click()
  expect(await page.locator('#view').isVisible()).toBe(true)
}, 20_000)

it('closes the preview menu without quitting the report or discarding a CSV path', async () => {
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
  await page.keyboard.type(':save draft.csv')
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
  expect(await page.getByRole('textbox').inputValue()).toBe(':save draft.csv')
  await button.click()
  await nav.locator('[aria-current]:focus').waitFor()
  await page.mouse.click(335, 360)
  expect(await nav.isVisible()).toBe(false)
  expect(await page.locator('#view').isVisible()).toBe(true)
}, 15000)

it('previews the clicked file on the right and follows the keyboard', async () => {
  const page = await openReport('dark')
  const images = page.locator('#image-preview img:visible')
  const rows = page.getByRole('option')
  const first = await images.getAttribute('src')
  expect(await images.evaluate(el => Reflect.get(el, 'naturalWidth') > 0)).toBe(
    true,
  )
  expect((await images.boundingBox())!.x).toBeGreaterThan(
    (await page.locator('#grid').boundingBox())!.x,
  )
  await rows.nth(2).click()
  expect(await images.getAttribute('src')).not.toBe(first)
  expect(await images.getAttribute('alt')).toContain(
    'socket-logo-color-on-dark',
  )
  expect(await page.locator('#detail').innerText()).not.toContain(
    'changed pixels',
  )
  await page.keyboard.press('ArrowUp')
  expect(await images.getAttribute('src')).toBe(first)

  await rows.nth(12).click()
  const size = page.locator('#image-preview-size')
  await expect.poll(() => size.innerText()).toBe('24 × 30 px · 100% fit')
  const mat = (await page.locator('#image-preview-art').boundingBox())!
  const detail = (await page.locator('#detail').boundingBox())!
  expect(detail.y).toBeGreaterThanOrEqual(mat.y + mat.height)
  expect(await page.getByText('Details', { exact: true }).count()).toBe(0)
  const fit = (await images.boundingBox())!
  expect(fit.height).toBeLessThan(mat.height)
  expect(fit.y + fit.height / 2).toBeCloseTo(mat.y + mat.height / 2)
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
  await plus.click()
  expect(await size.innerText()).toContain('50% fit')
})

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
    await test.mockMouse.click(8, 6)
    await expect
      .poll(() => source.mock.lastCall?.[0])
      .toBe(sampleImages[2]!.file)
    test.mockInput.pressKey('-')
    await expect
      .poll(async () => {
        await test.flush()
        return test.captureCharFrame()
      })
      .toContain('101 × 32 px · 75% fit')
    const frame = test.captureCharFrame()
    expect(frame).not.toContain('Details')
    expect(frame.indexOf('logos/PNG/')).toBeGreaterThan(frame.lastIndexOf('▀'))
  },
  20_000,
)
