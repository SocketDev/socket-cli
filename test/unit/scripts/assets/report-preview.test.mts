/// <reference lib="dom" />
/* global document, getComputedStyle */
import { readFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'

import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'

import { buildStandaloneHelp } from '../../../../scripts/refresh/header/help-preview.mts'
import { buildImagePreview } from '../../../../scripts/refresh/header/image-preview.mts'

const reportsReady = isBuiltin('node:ffi')
  ? import('../../../../scripts/refresh/header/report-preview.mjs').then(
      module => module.buildReportPreviews(),
    )
  : Promise.resolve([])

it.skipIf(!isBuiltin('node:ffi'))(
  'replays native reports and their keyboard controls offline',
  async () => {
    const reports = await reportsReady
    expect(reports.map(report => report.name)).toEqual([
      'analytics',
      'audit-log',
      'threat-feed',
    ])
    const browser = await chromium.launch({ channel: 'chrome' })
    onTestFinished(() => browser.close())
    await Promise.all(
      reports.map(async ({ html, name }) => {
        const page = await browser.newPage({
          offline: true,
          colorScheme: 'dark',
        })
        page.setDefaultTimeout(10_000)
        await page.setContent(html)
        const active = page.locator(
          name === 'analytics'
            ? '.report-content pre:visible'
            : '.report-content',
        )
        const first = await active.innerText()
        expect(await page.locator('.report-command').innerText()).toBe(
          'socket ' + name,
        )
        // Keep the axes in the graphs and the separators between cells.
        expect(first).not.toMatch(/^[┌└│]|[┐┘│]$/mu)
        const title = await page.locator('fieldset#view > legend').innerText()
        const titles: Record<string, string> = {
          analytics: 'Socket Analytics',
          'audit-log': 'Socket Audit Log',
          'threat-feed': 'Socket Threat Feed',
        }
        expect(title).toBe(titles[name])
        expect(await page.title()).toBe(title)
        const link = page.getByRole('button', { name: 'Export CSV' })
        expect(await link.evaluate(el => getComputedStyle(el).fontSize)).toBe(
          await page
            .locator('.keys')
            .evaluate(el => getComputedStyle(el).fontSize),
        )
        const destination = page.getByRole('textbox', { name: 'Save CSV' })
        await link.click()
        expect(await destination.isVisible()).toBe(false)
        const modifier = (await link.getAttribute('title'))?.startsWith('⌘')
          ? 'Meta'
          : 'Control'
        await page.keyboard.down(modifier)
        expect(
          await link.evaluate(el => getComputedStyle(el).textDecorationStyle),
        ).toBe('dotted')
        await page.keyboard.up(modifier)
        await link.click({ modifiers: [modifier] })
        expect(await destination.inputValue()).toBe(':save ')
        await destination.fill(':save ' + name + '.csv')
        const [file] = await Promise.all([
          page.waitForEvent('download'),
          destination.press('Enter'),
        ])
        expect(file.suggestedFilename()).toBe(name + '.csv')
        const csv = await readFile(await file.path(), 'utf8')
        const samples: Record<string, string> = {
          analytics: '"2025-06-01","total_critical_alerts",6',
          'audit-log': '"user.invite"',
          'threat-feed': '"pkg:pypi/demo-beta@0.4.2"',
        }
        expect(csv).toContain(samples[name])
        await page.keyboard.type(':save')
        await page.keyboard.press('Escape')
        expect(await destination.isVisible()).toBe(false)
        expect(await active.innerText()).toBe(first)
        // Advance the key flash explicitly so CI speed cannot decide its color.
        await page.clock.install({ time: new Date(0) })
        await page.clock.pauseAt(new Date(1000))
        const pressed = page.locator('kbd[data-pressed]')
        if (name === 'analytics') {
          await page.keyboard.press('a')
          expect(await pressed.innerText()).toBe('A')
          expect(await active.innerText()).toContain('press A to collapse')
          const beforeZoom = await active.innerText()
          await page.keyboard.press('+')
          expect(await page.locator('.keys').innerText()).toContain('+/- Zoom')
          expect(await page.locator('.keys').innerText()).toContain(
            'q/esc Quit',
          )
          expect(await active.innerText()).not.toBe(beforeZoom)
          await page.keyboard.press('-')
          expect(await active.innerText()).toBe(beforeZoom)
          await page.keyboard.press('a')
          expect(await active.innerText()).toBe(first)
        } else {
          const selected = active.locator('[aria-selected=true]')
          const rowColors = () =>
            selected.evaluate(el => [
              getComputedStyle(el).color,
              getComputedStyle(el).backgroundColor,
            ])
          const hover = active.getByRole('option').nth(2)
          const cellLeft = () =>
            hover
              .locator('span')
              .first()
              .evaluate(el => el.getBoundingClientRect().x)
          const beforeHover = await cellLeft()
          await hover.hover()
          expect(await cellLeft()).toBe(beforeHover)
          expect(
            await hover.evaluate(el => getComputedStyle(el, '::before').color),
          ).toBe('rgb(146, 219, 210)')
          await page.keyboard.press('ArrowDown')
          expect(await pressed.innerText()).toBe('↓')
          expect(await pressed.evaluate(el => getComputedStyle(el).color)).toBe(
            'rgb(227, 193, 255)',
          )
          expect(await rowColors()).toEqual([
            'rgb(227, 193, 255)',
            'rgb(41, 32, 46)',
          ])
          const row = await selected.innerText()
          await page.locator('#theme-toggle').click()
          expect(await selected.innerText()).toBe(row)
          expect(await rowColors()).toEqual([
            'rgb(127, 180, 223)',
            'rgb(35, 46, 57)',
          ])
          await active.press('ArrowUp')
          const up = page.locator('kbd[data-key="up"][data-pressed]')
          await expect
            .poll(() => up.evaluate(el => getComputedStyle(el).color))
            .toBe('rgb(127, 180, 223)')
          await page.keyboard.press('ArrowDown')
          await page.clock.runFor(500)
          expect(await pressed.count()).toBe(0)
          expect(
            await page
              .locator('kbd[data-key=down]')
              .evaluate(el => getComputedStyle(el).color),
          ).toBe('rgb(146, 219, 210)')
          const detail = name === 'audit-log' ? 'user.invite' : 'demo-beta'
          const preview = page.locator('#report-detail')
          expect(await preview.innerText()).toContain(detail)
          const footer = page.locator('.report-footer')
          const footerBox = (await footer.boundingBox())!
          const linkBox = (await link.boundingBox())!
          expect(linkBox.x + linkBox.width).toBeCloseTo(
            footerBox.x + footerBox.width,
          )
          expect(
            (await preview.boundingBox())!.y +
              (await preview.boundingBox())!.height,
          ).toBeLessThanOrEqual(footerBox.y)
          await page.keyboard.press('Enter')
          expect(await active.isVisible()).toBe(false)
          expect(await page.locator('#view').isVisible()).toBe(true)
          expect(await preview.innerText()).toContain(detail)
          expect(
            await preview.evaluate(el => el === document.activeElement),
          ).toBe(true)
          expect(await footer.innerText()).toContain('esc Back')
          expect(await link.isVisible()).toBe(true)
          await page.keyboard.press('Escape')
          expect(await selected.innerText()).toBe(row)
          expect(await preview.innerText()).toContain(detail)
        }
        await page.clock.resume()
        const widePanes = async () => {
          const listBox = (await page.locator('.report-table').boundingBox())!
          const detailBox = (await page
            .locator('.report-details')
            .boundingBox())!
          return (
            detailBox.x >= listBox.x + listBox.width &&
            detailBox.y === listBox.y
          )
        }
        await page.setViewportSize({ width: 1728, height: 839 })
        if (name === 'analytics') {
          await expect
            .poll(() => active.getAttribute('data-layout'))
            .toBe('wide')
          const last = await active.evaluate(el =>
            el.textContent?.split('\n').at(-1)?.trim(),
          )
          expect(last).toMatch(/2025-06-12/u)
        } else {
          await expect.poll(widePanes).toBe(true)
        }
        await page.setViewportSize({ width: 740, height: 620 })
        if (name === 'analytics') {
          await expect
            .poll(() => active.getAttribute('data-layout'))
            .toBe('medium')
        } else {
          await expect.poll(widePanes).toBe(false)
          const listBox = (await page.locator('.report-table').boundingBox())!
          const detailBox = (await page
            .locator('.report-details')
            .boundingBox())!
          expect(detailBox.y).toBeGreaterThanOrEqual(listBox.y + listBox.height)
          expect(detailBox.x).toBe(listBox.x)
        }
        await page.setViewportSize({ width: 1280, height: 720 })
        await page.keyboard.press('q')
        expect(await page.locator('#view').isVisible()).toBe(false)
        const reopen = (await page.locator('#again').boundingBox())!
        expect(reopen.width).toBeLessThan(
          (await page.locator('#console').boundingBox())!.width / 2,
        )
      }),
    )
  },
  60_000, // Three reports share one browser.
)

it('matches the Help terminal and remembers each mockup size separately', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  onTestFinished(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1728, height: 839 },
    reducedMotion: 'reduce',
  })
  const pages = new Map([
    ['/help', await buildStandaloneHelp()],
    ['/optimize/images', await buildImagePreview()],
  ])
  for (const { html, name } of await reportsReady) {
    pages.set('/' + name, html)
  }
  // Use one origin for all pages so they share the same browser storage.
  await page.route('https://socket-cli.localhost/**', route =>
    route.fulfill({
      contentType: 'text/html',
      body: pages.get(new URL(route.request().url()).pathname)!,
    }),
  )
  const bounds = () => page.locator('#console').boundingBox()
  const reset = page.locator('#reset-size')
  await page.goto('https://socket-cli.localhost/help')
  const full = (await bounds())!
  const frame = page.locator('fieldset#view')
  const helpFrame = await frame.boundingBox()
  const helpTitle = (await frame.locator('legend').boundingBox())!
  expect(full.height).toBe(731)
  expect(
    await page.locator('[data-side="right"]').getAttribute('aria-valuenow'),
  ).toBe('132')
  async function open(path: string) {
    await page.goto('https://socket-cli.localhost' + path)
    expect(await bounds()).toEqual(full)
    expect(await frame.boundingBox()).toEqual(helpFrame)
    expect(await frame.locator('legend').boundingBox()).toMatchObject({
      x: helpTitle.x,
      y: helpTitle.y,
      height: helpTitle.height,
    })
    expect(await reset.isDisabled()).toBe(true)
    await page.locator('[data-side="right"]').press('ArrowLeft')
    await page.locator('[data-side="bottom"]').press('ArrowUp')
    const resized = (await bounds())!
    expect(resized.width).toBeLessThan(full.width)
    expect(resized.height).toBeLessThan(full.height)
    return resized
  }
  // Visit in order so a shared key would affect the next mockup.
  const saved = new Map()
  for (const path of pages.keys()) {
    // eslint-disable-next-line no-await-in-loop -- Each visit uses the previous page's storage.
    saved.set(path, await open(path))
  }
  async function restore(path: string) {
    await page.goto('https://socket-cli.localhost' + path)
    expect(await bounds()).toEqual(saved.get(path))
    await reset.click()
    expect(await bounds()).toEqual(full)
    await page.reload()
    expect(await bounds()).toEqual(full)
  }
  for (const path of pages.keys()) {
    // eslint-disable-next-line no-await-in-loop -- Reset must leave later pages untouched.
    await restore(path)
  }
}, 30000)
