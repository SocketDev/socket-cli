/* global HTMLButtonElement HTMLCanvasElement HTMLInputElement HTMLSelectElement window */
/* eslint-disable no-await-in-loop -- The test advances one browser playhead in order. */

import { readFile } from 'node:fs/promises'

import { chromium } from 'playwright'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'

import { designPath } from '../../../../../scripts/refresh/header/artwork.mts'
import { editorDesignKeys } from '../../../../../scripts/refresh/header/editor-state.mts'
import { buildLogoEditor } from '../../../../../scripts/refresh/header/editor.mts'
import {
  headerBoltColor,
  headerShieldColumns,
} from '../../../../../src/utils/terminal/header/art.mts'

let html: string
let browser: Awaited<ReturnType<typeof chromium.launch>>

beforeAll(async () => {
  html = await buildLogoEditor()
  browser = await chromium.launch({ channel: 'chrome' })
}, 30_000)

afterAll(() => browser?.close())

it('uses the designer playback and effect toggles in text fallback mode', async () => {
  const page = await browser.newPage()
  onTestFinished(() => page.close())
  await page.route('https://designer.test/header', route =>
    route.fulfill({ contentType: 'text/html', body: html }),
  )
  await page.clock.install({ time: new Date(0) })
  await page.clock.pauseAt(new Date(1000))
  await page.goto('https://designer.test/header#text')
  const logo = page.getByRole('img', { name: 'Socket text logo' })
  const effects = [
    'animate-shield',
    'animate-word',
    'gleam-shield',
    'gleam-word',
  ] as const
  await page.locator('#word-style').evaluate((select: HTMLSelectElement) => {
    select.value = 'rim'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const enable = (effect: (typeof effects)[number], enabled: boolean) =>
    page
      .locator('#' + effect)
      .evaluate((control: HTMLInputElement, enabled) => {
        if (control.checked !== enabled) {
          control.click()
        }
      }, enabled)
  const capture = () =>
    logo.evaluate((canvas: HTMLCanvasElement, columns) => {
      const { height, width } = canvas
      const pixels = canvas
        .getContext('2d')!
        .getImageData(0, 0, width, height).data
      const split = columns * Number(canvas.dataset['tileColumnWidth'])
      const shield: number[] = []
      const word: number[] = []
      const alpha: number[] = []
      for (let i = 0; i < pixels.length; i += 4) {
        alpha.push(pixels[i + 3]!)
        if (pixels[i + 3]) {
          const region = (i / 4) % width < split ? shield : word
          region.push(...pixels.subarray(i, i + 3))
        }
      }
      return {
        shield: shield.join(','),
        word: word.join(','),
        alpha: alpha.join(','),
      }
    }, headerShieldColumns)

  for (const effect of effects) {
    await enable(effect, false)
  }
  const shieldTiles = await logo.evaluate(
    (canvas: HTMLCanvasElement, { bolt, columns }) => {
      const context = canvas.getContext('2d')!
      const tileWidth = Number(canvas.dataset['tileColumnWidth']) / 2
      const tileHeight = canvas.height / 9
      return Array.from({ length: 9 }, (_, y) =>
        Array.from({ length: columns * 2 }, (_, x) => {
          const [r, g, b, alpha] = context.getImageData(
            Math.floor((x + 0.5) * tileWidth),
            Math.floor((y + 0.5) * tileHeight),
            1,
            1,
          ).data
          return !alpha ? '.' : `${r};${g};${b}` === bolt ? '+' : '#'
        }).join(''),
      )
    },
    { columns: headerShieldColumns, bolt: headerBoltColor },
  )
  expect(shieldTiles).toEqual([
    '..........',
    '..######..',
    '##########',
    '####++####',
    '###++++###',
    '####++####',
    '.###+####.',
    '..######..',
    '....##....',
  ])

  const still = await capture()
  for (const effect of effects) {
    const region = effect.endsWith('-word') ? 'word' : 'shield'
    const other = region === 'word' ? 'shield' : 'word'
    await enable(effect, true)
    const seen = new Set()
    for (let frame = 0; frame < 8; frame++) {
      await page.clock.fastForward(300)
      const current = await capture()
      expect(current[other]).toBe(still[other])
      expect(current.alpha).toBe(still.alpha)
      seen.add(current[region])
    }
    expect(seen.size).toBeGreaterThan(1)
    await enable(effect, false)
    expect(await capture()).toEqual(still)
  }

  await enable('animate-shield', true)
  const togglePlayback = () =>
    page
      .locator('#preview-playback')
      .evaluate((button: HTMLButtonElement) => button.click())
  await page.clock.fastForward(800)
  await togglePlayback()
  const paused = await capture()
  await page.clock.fastForward(400)
  expect(await capture()).toEqual(paused)
  await togglePlayback()
  await page.clock.fastForward(400)
  expect(await capture()).not.toEqual(paused)

  await page
    .locator('[data-logo-mode="image"]')
    .evaluate((button: HTMLButtonElement) => button.click())
  expect(new URL(page.url()).hash).toBe('')
  await page.reload()
  expect(await logo.isVisible()).toBe(false)
}, 30_000)

it('keeps the shield gleam visible when the text wordmark is blank', async () => {
  const page = await browser.newPage()
  onTestFinished(() => page.close())
  const saved = JSON.parse(await readFile(designPath, 'utf8'))
  const draft = JSON.stringify({
    ...saved,
    blockFallback: ['', '', ''],
    gleam: { shield: 1 },
  })
  await page.addInitScript(
    ({ design, keys }) => {
      // eslint-disable-next-line n/no-unsupported-features/node-builtins -- Runs in Chromium.
      const storage = window.localStorage
      storage.setItem(keys.draft, design)
      storage.setItem(
        keys.preferences,
        JSON.stringify({ 'particles-shield': false, 'particles-word': false }),
      )
    },
    { design: draft, keys: editorDesignKeys },
  )
  // Isolate the shield sweep from the bolt's spill light.
  const editor = html.replace(
    '<style id="logo-motion-style">',
    '$&#bolt-light-color stop { stop-opacity: 0 !important; }',
  )
  await page.route('https://designer.test/header', route =>
    route.fulfill({ contentType: 'text/html', body: editor }),
  )
  await page.clock.install({ time: new Date(0) })
  await page.clock.pauseAt(new Date(1000))
  await page.goto('https://designer.test/header#text')
  const logo = page.getByRole('img', { name: 'Socket text logo' })
  const frames = new Set<string>()
  for (let i = 0; i < 8; i++) {
    const pixels = await logo.evaluate((canvas: HTMLCanvasElement, columns) => {
      const context = canvas.getContext('2d')!
      const width = Number(canvas.dataset['tileColumnWidth']) * columns
      const data = context.getImageData(0, 0, width, canvas.height / 3).data
      return data.join(',')
    }, headerShieldColumns)
    frames.add(pixels)
    await page.clock.fastForward(75)
  }
  expect(frames.size).toBeGreaterThan(1)
}, 30_000)

async function frames(angle: number, css = '', speed?: string) {
  const page = await browser.newPage()
  const editor = html
    .replace(
      /(<linearGradient id="word-gleam"[^>]*gradientTransform=")skewX\([^)]*\)/u,
      `$1skewX(${angle})`,
    )
    .replace('<style id="logo-motion-style">', '$&' + css)
  await page.route('https://designer.test/header', route =>
    route.fulfill({ contentType: 'text/html', body: editor }),
  )
  await page.clock.install({ time: new Date(0) })
  await page.clock.pauseAt(new Date(1000))
  await page.goto('https://designer.test/header#text')
  await page.locator('#animate-shield, #gleam-shield').evaluateAll(inputs => {
    for (const input of inputs as HTMLInputElement[]) {
      if (input.checked) {
        input.click()
      }
    }
  })
  if (speed) {
    await page
      .locator('#gleam-rate-word')
      .evaluate((slider: HTMLInputElement, value) => {
        slider.value = value
        slider.dispatchEvent(new Event('input', { bubbles: true }))
      }, speed)
  }
  const logo = page.getByRole('img', { name: 'Socket text logo' })
  const samples = []
  for (let i = 0; i < 4; i++) {
    await page.clock.fastForward(i ? 200 : 1300)
    samples.push(
      await logo.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL()),
    )
  }
  await page.close()
  return samples
}

it('projects SVG gleam angle, CSS light color, and designer speed onto the text pixels', async () => {
  const vertical = await frames(0)
  const slanted = await frames(-37)
  expect(new Set(vertical).size).toBeGreaterThan(1)
  expect(new Set(slanted).size).toBeGreaterThan(1)
  expect(slanted).not.toEqual(vertical)
  expect(
    await frames(-37, '#original-gleam stop { stop-color: lime !important; }'),
  ).not.toEqual(slanted)
  expect(await frames(-37, '', '120')).not.toEqual(slanted)
}, 30_000)
