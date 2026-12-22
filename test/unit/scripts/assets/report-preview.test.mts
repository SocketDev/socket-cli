/// <reference lib="dom" />
/* global document, getComputedStyle, HTMLImageElement, window */
import { readFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'

import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'

import { buildStandaloneHelp } from '../../../../scripts/refresh/header/help-preview.mts'
import { buildImagePreview } from '../../../../scripts/refresh/header/image-preview.mts'
import { servePreviews } from '../../../../scripts/test/preview-server.mts'

import type { Locator } from 'playwright'

async function checkLinkHover(target: Locator) {
  await target.hover()
  expect(
    await target.evaluate(el => {
      const style = getComputedStyle(el)
      return [
        style.cursor,
        style.color,
        style.textDecorationLine,
        style.textDecorationStyle,
      ]
    }),
  ).toEqual(['pointer', 'rgb(146, 219, 210)', 'underline', 'dotted'])
}

const reportsReady = isBuiltin('node:ffi')
  ? import('../../../../scripts/refresh/header/report-preview.mjs').then(
      module => module.buildReportPreviews(),
    )
  : Promise.resolve([])

it.skipIf(!isBuiltin('node:ffi'))(
  'grows alert bars to the captured terminal widths once per report',
  async () => {
    const reports = await reportsReady
    const browser = await chromium.launch({ channel: 'chrome' })
    onTestFinished(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 1550, height: 950 },
      reducedMotion: 'no-preference',
    })
    await page.clock.install({ time: new Date(0) })
    await page.clock.pauseAt(new Date(1000))
    await page.setContent(
      reports.find(report => report.name === 'analytics')!.html,
    )
    const active = page.locator('pre:visible')
    const bars = active.locator('[data-bar]')
    const lengths = async () =>
      (await bars.allTextContents()).map(text => text.length)
    const first = await bars.first().boundingBox()
    expect(await lengths()).toEqual([0, 0])
    await page.clock.runFor(200)
    const [growing] = await lengths()
    await page.clock.runFor(300)
    const full = await lengths()
    expect(growing).toBeGreaterThan(0)
    expect(growing).toBeLessThan(full[0]!)
    expect(full[1]).toBe(Math.round((full[0]! * 13) / 28))
    expect(await bars.first().boundingBox()).toEqual(first)
    const toggle = active.locator('[data-alerts]')
    await toggle.click()
    expect(await lengths()).toEqual([...full, 0, 0])
    await page.clock.runFor(80)
    const edge = bars.last().locator('span')
    expect(await edge.textContent()).toBe('╸')
    const opacity = () =>
      edge.evaluate(el => Number(getComputedStyle(el).opacity))
    const start = await opacity()
    await page.clock.runFor(80)
    expect(await opacity()).toBeGreaterThan(start)
    await page.clock.runFor(340)
    expect(await edge.count()).toBe(0)
    const expanded = await lengths()
    expect(expanded).toEqual([
      ...full,
      Math.round((full[0]! * 8) / 28),
      Math.round((full[0]! * 4) / 28),
    ])
    await toggle.click()
    await toggle.click()
    expect(await lengths()).toEqual(expanded)
    await page.keyboard.press('+')
    expect(await lengths()).toEqual(expanded)
  },
  30000,
)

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
          reducedMotion: 'reduce',
        })
        page.setDefaultTimeout(10_000)
        await page.setContent(html)
        const active = page.locator(
          name === 'analytics'
            ? '.report-content pre:visible'
            : '.report-content',
        )
        const scrollbar = await page
          .locator('.report-content')
          .evaluate(el => ({
            thumb: getComputedStyle(el, '::-webkit-scrollbar-thumb')
              .backgroundColor,
            track: getComputedStyle(el, '::-webkit-scrollbar-track')
              .backgroundColor,
            radius: getComputedStyle(el, '::-webkit-scrollbar-thumb')
              .borderRadius,
            gutter: Number.parseFloat(getComputedStyle(el).paddingRight),
          }))
        expect(scrollbar).toMatchObject({
          thumb: 'rgb(154, 158, 163)',
          track: 'rgb(37, 37, 39)',
          radius: '0px',
        })
        expect(scrollbar.gutter).toBeGreaterThan(0)
        const first = await active.innerText()
        expect(await page.locator('.header-command').innerText()).toBe(
          'socket ' + name,
        )
        // Keep the axes in the graphs and the separators between cells.
        expect(first).not.toMatch(/^[┌└│]|[┐┘│]$/mu)
        expect(
          await page.getByRole('img', { name: 'Socket logo' }).isVisible(),
        ).toBe(true)
        const title = await page
          .locator('#view > .head + fieldset > legend')
          .innerText()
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
        const command = page.locator('.header-command b')
        await page.evaluate(() => {
          // eslint-disable-next-line n/no-unsupported-features/node-builtins -- Browser clipboard stub.
          Object.defineProperty(window.navigator, 'clipboard', {
            value: {
              writeText(text: string) {
                document.body.dataset.copied = text
              },
            },
          })
        })
        expect(
          await page.locator('.header-command').getAttribute('title'),
        ).toBe('Click to copy')
        await checkLinkHover(command)
        await command.click()
        expect(await page.locator('body').getAttribute('data-copied')).toBe(
          await command.textContent(),
        )
        await checkLinkHover(link)
        expect(
          await command.evaluate(el => getComputedStyle(el).textDecorationLine),
        ).toBe('none')
        const titleHint = await link.getAttribute('title')
        expect(titleHint).toContain('Click to save CSV')
        const modifier = titleHint?.includes('⌘') ? 'Meta' : 'Control'
        await page.evaluate(() => {
          Object.defineProperty(globalThis, 'showSaveFilePicker', {
            configurable: true,
            value: undefined,
          })
        })
        const [file] = await Promise.all([
          page.waitForEvent('download'),
          link.click(),
        ])
        expect(file.suggestedFilename()).toBe(name + '.csv')
        const csv = await readFile(await file.path(), 'utf8')
        const samples: Record<string, string> = {
          analytics: '"2025-06-01","total_critical_alerts",6',
          'audit-log': '"user.invite"',
          'threat-feed': '"pkg:pypi/demo-beta@0.4.2"',
        }
        expect(csv).toContain(samples[name])
        expect(await link.getAttribute('title')).toContain('+s')
        await page.evaluate(() => {
          Object.defineProperty(globalThis, 'showSaveFilePicker', {
            value: async ({ suggestedName }: { suggestedName: string }) => {
              document.body.dataset.file = suggestedName
              throw new DOMException('Canceled', 'AbortError')
            },
          })
        })
        await page.keyboard.press('s')
        expect(await page.locator('body').getAttribute('data-file')).toBeNull()
        await page.keyboard.press(modifier + '+s')
        expect(await page.locator('body').getAttribute('data-file')).toBe(
          name + '.csv',
        )
        expect(await page.getByRole('textbox').count()).toBe(0)
        expect(await page.locator('#hint').isVisible()).toBe(false)
        expect(await active.innerText()).toBe(first)
        // Advance the key flash explicitly so CI speed cannot decide its color.
        await page.clock.install({ time: new Date(0) })
        await page.clock.pauseAt(new Date(1000))
        const pressed = page.locator('kbd[data-pressed]')
        if (name === 'analytics') {
          const toggle = active.getByRole('button', {
            name: /Top alert types/u,
          })
          expect(await toggle.getAttribute('aria-expanded')).toBe('false')
          expect(first).toMatch(/▶ Top alert types +Vulnerabilities/u)
          await page.keyboard.press('a')
          expect(await active.innerText()).toBe(first)
          await toggle.click()
          expect(await toggle.getAttribute('aria-expanded')).toBe('true')
          expect(await active.innerText()).toMatch(
            /▼ Top alert types +Vulnerabilities/u,
          )
          const beforeZoom = await active.innerText()
          expect(beforeZoom).toMatch(/^Current alerts *$/mu)
          expect(beforeZoom).toMatch(/^Added to main branch *$/mu)
          expect(beforeZoom).toMatch(/^Blocked on main branch *$/mu)
          const branches = active.getByText('main', { exact: true })
          expect(
            await branches.evaluateAll(nodes =>
              nodes.map(node => getComputedStyle(node).fontWeight),
            ),
          ).toEqual(['700', '700'])
          expect(beforeZoom).not.toMatch(/Critical (alerts|added|blocked)/u)
          expect(beforeZoom).toContain('●')
          expect(beforeZoom).not.toContain('q/esc Quit')
          await page.keyboard.press('+')
          expect(await page.locator('.keys').innerText()).toContain('+/- Zoom')
          expect(await page.locator('.keys').innerText()).toContain(
            'q/esc Quit',
          )
          expect(await active.innerText()).not.toBe(beforeZoom)
          await page.keyboard.press('-')
          expect(await active.innerText()).toBe(beforeZoom)
          await page.keyboard.press(modifier + '+a')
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
          expect(
            await footer.locator('.keys > span').allTextContents(),
          ).toEqual(['↑↓ Move', 'esc Back', 'q Quit'])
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
        if (name === 'analytics') {
          const layout = page.locator('.analytics-content')
          for (const width of [350, 740, 1190, 1728]) {
            // eslint-disable-next-line no-await-in-loop -- Check each responsive layout.
            await page.setViewportSize({ width, height: 620 })
            // eslint-disable-next-line no-await-in-loop -- Measure after each resize.
            await expect
              .poll(() =>
                layout.evaluate(el => {
                  const { overflowX, overflowY } = getComputedStyle(el)
                  return {
                    chartFits: el.scrollWidth === el.clientWidth,
                    overflowX,
                    overflowY,
                    scrollsVertically: el.scrollHeight > el.clientHeight,
                  }
                }),
              )
              .toEqual({
                chartFits: true,
                overflowX: 'hidden',
                overflowY: 'auto',
                scrollsVertically: true,
              })
          }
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
  const [help, images, reports] = await Promise.all([
    buildStandaloneHelp(),
    buildImagePreview(),
    reportsReady,
  ])
  const pages = new Map([
    ['/help', help],
    ['/optimize/images', images],
  ])
  for (const { html, name } of reports) {
    pages.set('/' + name, html)
  }
  const origin = await servePreviews(pages)
  const bounds = () => page.locator('#console').boundingBox()
  const reset = page.locator('#reset-size')
  await page.goto(origin + '/help')
  const full = (await bounds())!
  await page.keyboard.press('q')
  await page.setViewportSize({ width: 920, height: 810 })
  await expect.poll(async () => (await bounds())!.height).not.toBe(full.height)
  expect((await bounds())!.width).toBeGreaterThan(800)
  await page.locator('#again').click()
  expect(await page.locator('#view').isVisible()).toBe(true)
  await page.setViewportSize({ width: 1728, height: 839 })
  await expect.poll(bounds).toEqual(full)
  const frame = page.locator('#view > .head + fieldset')
  const helpFrame = await frame.boundingBox()
  const headerLogo = page.locator('#view > .head canvas.logo')
  const logoBox = await headerLogo.boundingBox()
  const metadata = page.locator('#view > .head .meta')
  const detailColumn = (await metadata.boundingBox())!.x
  const layout = await headerLogo.getAttribute('data-layout')
  const colors = () =>
    frame.evaluate(el => {
      const style = getComputedStyle(el)
      return [
        '--console-bg',
        '--console-accent',
        '--console-label',
        '--console-shortcut',
        '--console-hover',
        '--console-selection',
      ].map(key => style.getPropertyValue(key))
    })
  const palette = await colors()
  const helpKeys = (await page.locator('.keys').boundingBox())!
  const chrome = (await page.locator('.chrome').boundingBox())!
  const helpTitle = (await frame.locator('legend').boundingBox())!
  expect(full.height).toBe(731)
  expect(
    await page.locator('[data-side="right"]').getAttribute('aria-valuenow'),
  ).toBe('132')
  async function open(path: string) {
    await page.goto(origin + path)
    expect(await bounds()).toEqual(full)
    expect(await frame.boundingBox()).toEqual(helpFrame)
    expect(await headerLogo.boundingBox()).toEqual(logoBox)
    expect((await metadata.boundingBox())!.x).toBe(detailColumn)
    expect(await headerLogo.getAttribute('data-layout')).toBe(layout)
    expect(await colors()).toEqual(palette)
    const header = (await page.locator('#view > .head').boundingBox())!
    expect(header.y + header.height).toBeLessThanOrEqual(helpFrame!.y)
    // Measure to the top of the title, which sits across the panel border.
    const middle = (chrome.y + chrome.height + helpTitle.y) / 2
    expect(helpTitle.y - logoBox!.y - logoBox!.height).toBeGreaterThanOrEqual(
      helpTitle.height / 2 - 0.5,
    )
    for (const selector of ['.head .logo', '.head .meta']) {
      // eslint-disable-next-line no-await-in-loop -- Check each part in the current mockup.
      const box = (await page.locator(selector).boundingBox())!
      expect(box.y + box.height / 2).toBeCloseTo(middle, 0)
    }
    const keys = page.locator('.report-footer .keys')
    const shortcuts = await keys.locator('span').allTextContents()
    expect(shortcuts[0]).toBe('↑↓ Move')
    expect(shortcuts.at(-1)).toBe('q/esc Quit')
    if (path === '/analytics' || path === '/optimize/images') {
      expect(shortcuts[1]).toBe('+/- Zoom')
    }
    const content = frame.locator('legend + *')
    if (path === '/help') {
      await page.locator('[data-cmd="scan"] > summary').click()
      // Stop partway through a row to check the list's clipping edge.
      expect(
        await content.evaluate(el => {
          el.scrollTop = 23
          return el.scrollTop
        }),
      ).toBe(23)
    }
    const viewport = (await content.boundingBox())!
    const bar = (await keys.boundingBox())!
    expect(bar.y).toBeCloseTo(helpKeys.y, 0)
    const above = bar.y - viewport.y - viewport.height
    // Exclude the one-pixel panel border.
    const below = helpFrame!.y + helpFrame!.height - 1 - bar.y - bar.height
    const top = viewport.y - helpTitle.y - helpTitle.height
    expect(top).toBeCloseTo(14, 0)
    expect(above).toBeCloseTo(top, 0)
    expect(below).toBeCloseTo(above, 0)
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
    await page.goto(origin + path)
    expect(await bounds()).toEqual(saved.get(path))
    await page.locator('[data-side="right"]').press('Home')
    expect(
      await page
        .locator('.report-footer')
        .evaluate(el => el.scrollWidth - el.clientWidth),
    ).toBe(0)
    await reset.click()
    expect(await bounds()).toEqual(full)
    await page.reload()
    expect(await bounds()).toEqual(full)
    const toggle = page.locator('#version-toggle')
    const command =
      path === '/help'
        ? 'socket --help'
        : path === '/optimize/images'
          ? 'socket optimize --images'
          : 'socket ' + path.slice(1)
    const title = await frame.locator('legend').innerText()
    expect(await toggle.textContent()).toBe('ver2')
    expect(await metadata.innerText()).toContain(command)
    await toggle.click()
    expect(await toggle.textContent()).toBe('ver1')
    const lines = (await page.locator('.npm-header').innerText()).split('\n')
    expect(lines).toHaveLength(4)
    expect(lines[3]).toContain(
      'Command: `' + command.split(' --')[0] + '`, cwd: ~',
    )
    expect(await page.locator('.npm-header').isVisible()).toBe(true)
    expect(await headerLogo.isVisible()).toBe(false)
    const output = page.locator('.npm-output')
    expect(await output.isVisible()).toBe(true)
    expect(await frame.isVisible()).toBe(false)
    if (path === '/help') {
      expect(await output.innerText()).toContain('Deprecated')
    } else if (path === '/optimize/images') {
      expect(await output.innerText()).toContain('Use --csv')
    } else {
      const image = output.getByRole('img', {
        name: 'socket ' + path.slice(1) + ' in npm v1',
      })
      const capture = await readFile(
        new URL(
          '../../../snapshots/termless/tui.npm.' + path.slice(1) + '.svg',
          import.meta.url,
        ),
        'utf8',
      )
      const src = await image.evaluate(async (el: HTMLImageElement) => {
        await el.decode()
        return el.src
      })
      const svg = Buffer.from(src.split(',')[1]!, 'base64').toString()
      // Only the 40px window bar is cropped. Keep all terminal cells.
      expect(svg).toContain('viewBox="0 40 ')
      expect(svg.slice(svg.indexOf('<defs>'))).toBe(
        capture.slice(capture.indexOf('<defs>')),
      )
    }
    // On a fresh page with v1 saved, there is no prior v2 focus to restore.
    await page.reload()
    expect(await output.isVisible()).toBe(true)
    await page.keyboard.press('q')
    expect(await output.isVisible()).toBe(true)
    await toggle.click()
    expect(
      await frame.evaluate(el => el.contains(document.activeElement)),
    ).toBe(true)
    expect(await output.isVisible()).toBe(false)
    expect(await page.locator('.npm-header').isVisible()).toBe(false)
    expect(await headerLogo.isVisible()).toBe(true)
    expect(await metadata.innerText()).toContain(command)
    expect(await frame.locator('legend').innerText()).toBe(title)
    expect(await frame.isVisible()).toBe(true)
  }
  for (const path of pages.keys()) {
    // eslint-disable-next-line no-await-in-loop -- Reset must leave later pages untouched.
    await restore(path)
  }
}, 30000)
