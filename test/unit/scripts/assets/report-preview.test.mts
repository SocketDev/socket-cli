/// <reference lib="dom" />
/* global getComputedStyle */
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
        await page.setContent(html)
        const active = page.locator('#view pre:visible')
        const first = await active.innerText()
        expect(first.startsWith('socket ' + name)).toBe(true)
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
        const pressed = page.locator('kbd[data-pressed]')
        if (name === 'analytics') {
          await page.keyboard.press('a')
          expect(await pressed.innerText()).toBe('A')
          expect(await active.innerText()).toContain('press A to collapse')
          await page.keyboard.press('+')
          expect(await page.locator('.keys').innerText()).toContain('⊖')
          await page.keyboard.press('-')
          await page.keyboard.press('a')
          expect(await active.innerText()).toBe(first)
        } else {
          const selected = active.locator('[aria-selected=true]')
          const rowColors = () =>
            selected
              .locator('span')
              .filter({ hasText: '▶' })
              .evaluate(el => [
                getComputedStyle(el).color,
                getComputedStyle(el).backgroundColor,
              ])
          await active.getByRole('option').nth(2).hover()
          const hover = active.locator('[aria-selected=false]').nth(1)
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
          await page.keyboard.press('ArrowUp')
          expect(await pressed.evaluate(el => getComputedStyle(el).color)).toBe(
            'rgb(127, 180, 223)',
          )
          await page.keyboard.press('ArrowDown')
          await pressed.waitFor({ state: 'hidden', timeout: 2000 })
          expect(
            await page
              .locator('kbd[data-key=down]')
              .evaluate(el => getComputedStyle(el).color),
          ).toBe('rgb(146, 219, 210)')
          const detail = name === 'audit-log' ? 'user.invite' : 'demo-beta'
          const details = (await active.innerText()).split('\nDetails ')[1]
          expect(details).toContain(detail)
          await page.keyboard.press('Enter')
          expect(await page.locator('#selection').innerText()).toContain(detail)
          await page.locator('#again').click()
          expect(await active.innerText()).toBe(first)
        }
        await page.keyboard.press('q')
        expect(await page.locator('#view').isVisible()).toBe(false)
      }),
    )
  },
  30000,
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
