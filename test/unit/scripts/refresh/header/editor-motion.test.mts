/* global document SVGPathElement DOMPoint OffscreenCanvasRenderingContext2D CanvasRenderingContext2D ImageBitmap HTMLElement HTMLButtonElement HTMLCanvasElement HTMLInputElement HTMLSelectElement window */
/* eslint-disable no-await-in-loop -- The test advances one browser playhead in order. */

import { chromium } from 'playwright'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'

import { buildLogoEditor } from '../../../../../scripts/refresh/header/editor.mts'
import { buildStandaloneHelp } from '../../../../../scripts/refresh/header/help-preview.mts'
import {
  blockMask,
  blockTiles,
} from '../../../../../src/utils/terminal/header/block-grid.mts'
import {
  createBlockFrame,
  unicodeBlockArtwork,
} from '../../../../../src/utils/terminal/header/block-logo.mts'

let html: string
let help: string
let browser: Awaited<ReturnType<typeof chromium.launch>>

beforeAll(async () => {
  html = await buildLogoEditor()
  help = await buildStandaloneHelp()
  browser = await chromium.launch({ channel: 'chrome' })
}, 30_000)

afterAll(() => browser?.close())

it('keeps the shield by the chevron and only moves the active rail', async () => {
  const page = await browser.newPage()
  onTestFinished(() => page.close())
  await page.route('https://designer.test/header', route =>
    route.fulfill({ contentType: 'text/html', body: html }),
  )
  await page.goto('https://designer.test/header')
  const positions = await page.evaluate(() => {
    const button = document.querySelector('#fallback-toggle')!
    const heading = document.querySelector('#view > summary')!
    function position() {
      const icon = button.getBoundingClientRect()
      const row = heading.getBoundingClientRect()
      return {
        gap: row.right - icon.right,
        center: icon.y + icon.height / 2 - row.top - row.height / 2,
        logo: document.querySelector('.preview-mark')!.getBoundingClientRect()
          .x,
      }
    }
    const samples = [position()]
    for (const id of ['shield', 'letters', 'shield', 'letters']) {
      const rail = document.getElementById(id + '-panel')!
      const selector = rail.hasAttribute('data-open')
        ? '.rail-heading'
        : '.rail-tab'
      const before = heading.getBoundingClientRect()
      rail.querySelector<HTMLButtonElement>(selector)!.click()
      const [animation] = rail.getAnimations({ subtree: true })
      animation!.pause()
      animation!.currentTime = 40
      const after = heading.getBoundingClientRect()
      const fixed = id === 'shield' ? 'right' : 'left'
      if (before[fixed] !== after[fixed]) {
        throw new Error('The opposite edge moved')
      }
      samples.push(position())
      animation!.finish()
      samples.push(position())
    }
    return samples
  })
  expect(positions[0]!.center).toBeCloseTo(0)
  expect(positions[0]!.gap).toBeGreaterThan(20)
  expect(positions[0]!.gap).toBeLessThan(40)
  for (const position of positions) {
    expect(position).toEqual(positions[0])
  }
})

it.each(['bitmap', 'canvas', 'refused', 'mockup'])(
  'loops the gleam only in the Designer with %s rendering',
  async mode => {
    const mockup = mode === 'mockup'
    const page = await browser.newPage()
    onTestFinished(() => page.close())
    await page.route('https://designer.test/help', route =>
      route.fulfill({ contentType: 'text/html', body: mockup ? help : html }),
    )
    await page.addInitScript(mode => {
      const counters = { writes: 0, released: 0, created: 0 }
      Object.assign(window, { counters })
      for (const prototype of [
        CanvasRenderingContext2D.prototype,
        OffscreenCanvasRenderingContext2D.prototype,
      ]) {
        const put = prototype.putImageData
        prototype.putImageData = function (...args) {
          counters.writes++
          return Reflect.apply(put, this, args)
        }
      }
      const close = ImageBitmap.prototype.close
      ImageBitmap.prototype.close = function () {
        counters.released++
        return close.call(this)
      }
      if (mode === 'mockup') {
        const prototype = window.OffscreenCanvas.prototype
        const transfer = prototype.transferToImageBitmap
        prototype.transferToImageBitmap = function () {
          counters.created++
          return transfer.call(this)
        }
      }
      if (mode === 'canvas') {
        Object.defineProperty(window, 'OffscreenCanvas', { value: undefined })
      } else if (mode === 'refused') {
        window.OffscreenCanvas.prototype.transferToImageBitmap = () => {
          throw new Error('No bitmap available')
        }
      }
    }, mode)
    await page.clock.install({ time: new Date(0) })
    await page.clock.pauseAt(new Date(1000))
    await page.goto('https://designer.test/help')
    const logo = page.locator('canvas.logo')
    await expect
      .poll(() =>
        logo.evaluate(
          (canvas: HTMLCanvasElement) => canvas.style.backgroundImage,
        ),
      )
      .toBe('none')
    const capture = () =>
      logo.evaluate((canvas: HTMLCanvasElement) => ({
        ...Reflect.get(window, 'counters'),
        pixels: canvas.toDataURL(),
      }))
    await page.clock.fastForward(720)
    const first = await capture()
    expect(first.writes).toBeGreaterThan(0)
    // Compare the same particle position one full cycle later.
    await page.clock.fastForward(2500)
    expect((await capture()).pixels === first.pixels).toBe(false)
    await page.clock.fastForward(2500)
    const second = await capture()
    if (mockup) {
      expect(second.pixels === first.pixels).toBe(false)
      expect(second.writes).toBe(first.writes)
      await page.clock.fastForward(500)
      expect((await capture()).pixels === second.pixels).toBe(false)
      // Target Help's quit handler while the browser clock is paused.
      await page
        .locator('#list > details[open] > summary')
        .dispatchEvent('keydown', { key: 'q' })
      expect(await page.locator('#view').isHidden()).toBe(true)
      // A single sweep has no reason to cache bitmaps for a later cycle.
      expect(await capture()).toMatchObject({ created: 0, released: 0 })
      await page.locator('#again').click()
      await page.clock.fastForward(720)
      expect((await capture()).pixels === first.pixels).toBe(true)
      return
    }
    expect(second.pixels === first.pixels).toBe(true)
    expect(second.writes - first.writes).toBe(mode === 'bitmap' ? 0 : 1)
    await page.locator('#columns').selectOption('20', { force: true })
    expect((await capture()).released).toBe(mode === 'bitmap' ? 1 : 0)
  },
  30_000,
)

it('uses the designer playback and effect toggles in the Unicode block fallback', async () => {
  const page = await browser.newPage()
  onTestFinished(() => page.close())
  await page.route('https://designer.test/header', route =>
    route.fulfill({ contentType: 'text/html', body: html }),
  )
  await page.clock.install({ time: new Date(0) })
  await page.clock.pauseAt(new Date(1000))
  await page.goto('https://designer.test/header#text')
  const logo = page.getByRole('img', {
    name: 'Socket logo, Unicode block fallback',
  })
  const effects = [
    'animate-shield',
    'animate-word',
    'gleam-shield',
    'gleam-word',
  ] as const
  const initialWidth = await logo.evaluate((canvas: HTMLCanvasElement) =>
    canvas.toDataURL(),
  )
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
    }, unicodeBlockArtwork.wordColumn)

  for (const effect of effects) {
    await enable(effect, false)
  }
  await page.clock.fastForward(100)
  await expect
    .poll(() =>
      logo.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL()),
    )
    .not.toBe(initialWidth)
  const still = await capture()
  for (const effect of effects) {
    const region = effect.endsWith('-word') ? 'word' : 'shield'
    const other = region === 'word' ? 'shield' : 'word'
    await enable(effect, true)
    const seen = new Set()
    for (let frame = 0; frame < 8; frame++) {
      await page.clock.fastForward(300)
      const current = await capture()
      expect(
        current[other] === still[other],
        `The ${other} pixels stay still during ${effect}`,
      ).toBe(true)
      expect(current.alpha).toBe(still.alpha)
      seen.add(current[region])
    }
    expect(seen.size).toBeGreaterThan(1)
    await enable(effect, false)
    expect(await capture()).toEqual(still)
  }

  await enable('animate-shield', true)
  await enable('gleam-shield', true)
  const togglePlayback = () =>
    page
      .locator('#preview-playback')
      .evaluate((button: HTMLButtonElement) => button.click())
  await page.clock.fastForward(800)
  await togglePlayback()
  await page
    .locator('#gleam-rate-shield')
    .evaluate((input: HTMLInputElement) => {
      input.value = '120'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const paused = await capture()
  await page.clock.fastForward(400)
  expect(await capture()).toEqual(paused)
  await page.reload()
  await page.clock.fastForward(400)
  expect(await capture()).toEqual(paused)
  await togglePlayback()
  await page.clock.fastForward(400)
  expect(await capture()).not.toEqual(paused)

  const mode = page.locator('#view .console-logo-mode')
  const toggle = mode.getByRole('button')
  expect((await mode.innerText()).trim()).toBe('')
  expect(await toggle.getAttribute('title')).toBe('Show compact header')
  expect(await toggle.getAttribute('aria-label')).toBe('Show compact header')
  const icon = await toggle
    .locator('[data-mode="block"] path')
    .evaluate(path => {
      const shape = path as SVGPathElement
      return Array.from({ length: 9 }, (_, y) =>
        Array.from({ length: 11 }, (_, x) =>
          shape.isPointInFill(new DOMPoint(x + 0.5, y + 0.5)),
        ),
      )
    })
  const shield = blockTiles(unicodeBlockArtwork, 2, 3).filter(
    tile => tile.kind === 'shield',
  )
  expect(icon).toEqual(
    Array.from({ length: 9 }, (_, y) =>
      Array.from({ length: 11 }, (_, x) =>
        shield.some(tile => tile.x === x && tile.y === y),
      ),
    ),
  )
  expect(
    await page
      .locator('#columns')
      .evaluate(el => el.closest('.preview-choice')!.hasAttribute('hidden')),
  ).toBe(true)
  const cycle = () =>
    toggle.evaluate((button: HTMLButtonElement) => button.click())
  await cycle()
  expect(await toggle.getAttribute('title')).toBe('Show image logomark')
  expect(await toggle.getAttribute('aria-label')).toBe('Show image logomark')
  expect(new URL(page.url()).hash).toBe('')
  await page.reload()
  expect(await toggle.locator('svg:visible').getAttribute('data-mode')).toBe(
    'compact',
  )
  expect(await page.locator('.compact-header').innerText()).toMatch(
    /^socket --help · v\S+ · no org · token disabled$/u,
  )
  expect(await page.locator('.head .meta').isVisible()).toBe(false)
  expect(await page.locator('.head [role="img"]:visible').count()).toBe(0)
  await cycle()
  expect(await toggle.getAttribute('title')).toBe('Show block fallback')
  expect(await toggle.getAttribute('aria-label')).toBe('Show block fallback')
  expect(new URL(page.url()).hash).toBe('')
  await page.reload()
  expect(await logo.isVisible()).toBe(false)
}, 30_000)

it('keeps the gleam in place when the particle loop changes after two passes', async () => {
  const page = await browser.newPage()
  onTestFinished(() => page.close())
  await page.route('https://designer.test/header', route =>
    route.fulfill({ contentType: 'text/html', body: html }),
  )
  await page.clock.install({ time: new Date(0) })
  await page.clock.pauseAt(new Date(1000))
  await page.goto('https://designer.test/header')
  const position = () => page.locator('#word-gleam').getAttribute('x1')
  const speed = (value: string) =>
    page
      .locator('#particles-shield-speed')
      .evaluate((input: HTMLInputElement, value) => {
        input.value = value
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }, value)

  await page.clock.fastForward(11_200)
  const active = await position()
  await speed('1.2')
  expect(await position()).toBe(active)
  await page.clock.fastForward(3900)
  const resting = await position()
  expect(resting).not.toBe(active)
  await speed('0.8')
  expect(await position()).toBe(resting)
  await page.clock.fastForward(200)
  expect(await position()).not.toBe(resting)
})

it('paints the terminal colors as the bolt lights and shield glints move', async () => {
  const page = await browser.newPage()
  onTestFinished(() => page.close())
  await page.route('https://designer.test/header', route =>
    route.fulfill({ contentType: 'text/html', body: html }),
  )
  await page.clock.install({ time: new Date(0) })
  await page.clock.pauseAt(new Date(1000))
  await page.goto('https://designer.test/header#text')

  const tiles = blockTiles(unicodeBlockArtwork)
  const points = tiles.map(({ u, v }) => [
    (u * unicodeBlockArtwork.inkColumns) / unicodeBlockArtwork.columns,
    v + 0.5,
  ])
  const terminal = createBlockFrame()
  const terminalColors = () =>
    tiles.map(({ bit, column, kind, row }) => {
      const [glyph, ink, background] = terminal.rows[row]!.cells[column]!
      return kind === 'word' || blockMask(glyph, 3) & bit ? ink : background
    })
  const rest = terminalColors()
  let previous = 0
  let boltLit = false
  const glintPositions = new Set<string>()
  for (const elapsed of [0, 50, 500, 1700, 2700, 3600, 4900, 5000, 5250]) {
    if (elapsed !== previous) {
      await page.clock.fastForward(elapsed - previous)
    }
    previous = elapsed
    const colors = await page
      .locator('.unicode-block-logo')
      .evaluate((canvas: HTMLCanvasElement, points) => {
        const { height, width } = canvas
        const pixels = canvas
          .getContext('2d')!
          .getImageData(0, 0, width, height).data
        return points.map(([u, v]) => {
          const offset =
            (Math.floor(v! * height) * width + Math.floor(u! * width)) * 4
          return (
            (pixels[offset]! << 16) |
            (pixels[offset + 1]! << 8) |
            pixels[offset + 2]!
          )
        })
      }, points)
    terminal.update(elapsed)
    expect(colors, `Terminal frame at ${elapsed} ms`).toEqual(terminalColors())
    const litBlocks: number[] = []
    for (const [i, tile] of tiles.entries()) {
      if (colors[i] === rest[i]) {
        continue
      }
      if (tile.kind === 'bolt') {
        boltLit = true
      }
      if (elapsed >= 2700 && elapsed < 5000 && tile.kind === 'shield') {
        litBlocks.push(i)
      }
    }
    if (litBlocks.length) {
      glintPositions.add(litBlocks.join(','))
    }
  }
  expect(boltLit).toBe(true)
  expect(glintPositions.size).toBeGreaterThan(1)
}, 30_000)

it('renders the saved block design when the generated logo is stale', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  onTestFinished(() => page.close())
  const editor = html.replace(
    /saved: (\{.*?\}), generatedMatches: true/u,
    (_, json) => {
      const design = JSON.parse(json)
      design.blockFallback[0] = '█'.repeat(28)
      return `saved: ${JSON.stringify(design)}, generatedMatches: false`
    },
  )
  await page.route('https://designer.test/header', route =>
    route.fulfill({ contentType: 'text/html', body: editor }),
  )
  await page.goto('https://designer.test/header#text')
  // The wider first row adds two columns beyond the shipped artwork.
  await expect
    .poll(() =>
      page
        .locator('.unicode-block-logo')
        .evaluate(
          (canvas: HTMLCanvasElement) =>
            canvas.width / Number(canvas.dataset['tileColumnWidth']),
        ),
    )
    .toBe(31)
})

it('keeps the shield and bolt when the layout or outline color changes', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  onTestFinished(() => page.close())
  await page.route('https://designer.test/header', route =>
    route.fulfill({ contentType: 'text/html', body: html }),
  )
  await page.goto('https://designer.test/header#text')
  const logo = page.getByRole('img', {
    name: 'Socket logo, Unicode block fallback',
  })
  const snapshot = () =>
    logo.evaluate((canvas: HTMLCanvasElement) => {
      const { height, width } = canvas
      const pixels = canvas
        .getContext('2d')!
        .getImageData(0, 0, width, height).data
      return {
        color: canvas.toDataURL(),
        shape: pixels.filter((_, i) => i % 4 === 3).join(','),
        height,
        width,
      }
    })
  // Read the center of each sextant, including the spaces behind the bolt.
  const shield = () =>
    logo.evaluate((canvas: HTMLCanvasElement) => {
      const context = canvas.getContext('2d')!
      const dx = Number(canvas.dataset['tileColumnWidth']) / 2
      const dy = canvas.height / 9
      const palette = [
        'ff00aa',
        'e719c0',
        'd029d5',
        'b837e6',
        'a044f5',
        '8c50ff',
        'f7f3ef',
      ]
      return Array.from({ length: 9 }, (_, row) =>
        Array.from({ length: 12 }, (_, column) => {
          const pixel = context.getImageData(
            (column + 0.5) * dx,
            (row + 0.5) * dy,
            1,
            1,
          ).data
          if (!pixel[3]) {
            return '.'
          }
          const hex = Array.from(pixel.slice(0, 3), value =>
            value.toString(16).padStart(2, '0'),
          ).join('')
          return '012345B'[palette.indexOf(hex)] ?? '?'
        }).join(''),
      )
    })
  const expected = [
    '..1122334...',
    '00112233445.',
    '00112B33445.',
    '0011BB33445.',
    '001BBBBB445.',
    '00112BB3445.',
    '.0112B3344..',
    '..1122334...',
    '....223.....',
  ]
  await page.locator('#animate-shield, #gleam-shield').evaluateAll(inputs => {
    for (const input of inputs as HTMLInputElement[]) {
      if (input.checked) {
        input.click()
      }
    }
  })
  expect(await shield()).toEqual(expected)
  const before = await snapshot()
  await page.locator('#layout').evaluate((select: HTMLSelectElement) => {
    select.value = 'larger'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await page
    .locator('#shield-outline-color')
    .evaluate((input: HTMLInputElement) => {
      input.value = '#16a34a'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  await expect.poll(async () => (await snapshot()).color).not.toBe(before.color)
  const after = await snapshot()
  await page
    .locator('#shield-outline-color-default')
    .evaluate((button: HTMLButtonElement) => button.click())
  await expect.poll(shield).toEqual(expected)
  expect([after.width, after.height, after.shape]).toEqual([
    before.width,
    before.height,
    before.shape,
  ])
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
  const logo = page.getByRole('img', {
    name: 'Socket logo, Unicode block fallback',
  })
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

it('resets only the selected effects and restores them on Cancel after reload', async () => {
  const page = await browser.newPage()
  onTestFinished(() => page.close())
  await page.route('https://designer.test/header', route =>
    route.fulfill({
      contentType: 'text/html',
      body: html.replace('<html', '<html data-save-endpoint="/save"'),
    }),
  )
  await page.goto('https://designer.test/header')
  const click = (id: string) =>
    page.locator('#' + id).evaluate((element: HTMLElement) => element.click())
  await page.route('https://designer.test/save', route =>
    route.fulfill({ json: { file: 'test.json' } }),
  )
  async function saveDesign() {
    const request = page.waitForRequest('https://designer.test/save')
    await click('save')
    return (await request).postDataJSON()
  }
  const reset = page.locator('#reset-shield')
  expect(await reset.isDisabled()).toBe(true)
  await click('animate-shield')
  expect(await reset.isEnabled()).toBe(true)
  await page
    .locator('#gleam-rate-shield')
    .evaluate((input: HTMLInputElement) => {
      input.value = '120'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  await click('gleam-shield')
  await click('gleam-word')
  const state = () =>
    Promise.all([
      page.locator('#animate-shield').isChecked(),
      page.locator('#gleam-shield').isChecked(),
      page.locator('#gleam-rate-shield').inputValue(),
      page.locator('#gleam-word').isChecked(),
    ])
  await page.reload()
  expect(await state()).toEqual([false, false, '120', false])
  await click('reset-shield')
  expect(await state()).toEqual([true, true, '25', false])
  expect(await saveDesign()).toMatchObject({
    gleam: { shield: 0.25 },
    particles: { shield: { animate: true } },
  })
  await page.reload()
  await click('reset-shield')
  expect(await state()).toEqual([false, false, '120', false])
  await page.reload()
  expect(await state()).toEqual([false, false, '120', false])
  const design = await saveDesign()
  expect(design.gleam).toEqual({})
  expect(design.particles.shield).not.toHaveProperty('animate')
}, 30_000)

it('restores the brush only in an open Gap Fill panel and clears it on Reset design', async () => {
  const page = await browser.newPage()
  onTestFinished(() => page.close())
  await page.route('https://designer.test/header', route =>
    route.fulfill({ contentType: 'text/html', body: html }),
  )
  await page.goto('https://designer.test/header')
  const gap = page.locator('#gap-brush')
  const paint = gap.locator('[data-brush="paint"]')
  await gap.locator('summary').click()
  await paint.click()
  await page.locator('#shield-fill-size').fill('62')
  await page.reload()
  expect(await paint.getAttribute('aria-pressed')).toBe('true')
  expect(await page.locator('#shield-fill-size').inputValue()).toBe('62')
  expect(await page.locator('#word-fill-size').inputValue()).toBe('62')
  await gap.locator('summary').click()
  await page.reload()
  expect(await paint.getAttribute('aria-pressed')).toBe('false')
  page.once('dialog', dialog => dialog.accept())
  await Promise.all([
    page.waitForEvent('load'),
    page.locator('#reset-design').click(),
  ])
  expect(await page.locator('#shield-fill-size').inputValue()).toBe('100')
}, 30_000)

it('compares terminal costs at each rate without changing the design', async () => {
  const page = await browser.newPage({ colorScheme: 'dark' })
  onTestFinished(() => page.close())
  await page.route('https://designer.test/header', route =>
    route.fulfill({ contentType: 'text/html', body: html }),
  )
  await page.goto('https://designer.test/header#text')
  await page.goto('https://designer.test/header#traffic')
  const panel = page.locator('[data-panel="traffic"]')
  const select = panel.locator('#traffic-rate')
  const built = panel.locator('#graphic-rate')
  const draft = panel.locator('#draft-rate')
  expect(await select.inputValue()).toBe('60')
  const initial = await built.textContent()
  const note = panel.locator('#traffic-draft')
  expect(await note.textContent()).toContain('every five seconds')
  expect(await panel.locator('#cache-note').textContent()).toContain(
    'from disk',
  )
  const transfer = panel.locator('#traffic-transfer')
  expect(await transfer.inputValue()).toBe('local')
  const start = panel.locator('#traffic-start')
  const shared = await start.textContent()
  await transfer.selectOption('direct')
  expect(await panel.locator('#traffic-start').textContent()).toContain(
    'Sheet and first sweep',
  )
  expect(await panel.locator('#traffic-motion').textContent()).toContain(
    'Largest frame in first 5 s',
  )
  expect(await built.textContent()).toBe(initial)
  expect(await start.textContent()).not.toBe(shared)
  expect(await panel.locator('#transfer-note').textContent()).toContain(
    'reuses',
  )
  expect(await panel.locator('#traffic-motion').textContent()).toContain(
    '0 uploads',
  )
  await transfer.selectOption('local')
  expect(await draft.textContent()).toBe(initial)
  const preview = await page.locator('#sprite-counts').textContent()
  expect(
    await page.locator('#sheet-note').getAttribute('hidden'),
  ).not.toBeNull()
  await select.selectOption('30')
  expect(await page.locator('#sheet-note').textContent()).toContain('60 FPS')
  expect(await built.textContent()).not.toBe(initial)
  expect(await page.locator('#sprite-counts').textContent()).toBe(preview)
  await page.reload()
  expect(await select.isVisible()).toBe(true)
  expect(await select.inputValue()).toBe('30')
  const sample = await built.textContent()
  await page
    .locator('#gleam-rate-word')
    .evaluate((slider: HTMLInputElement) => {
      slider.value = slider.min
      slider.dispatchEvent(new Event('input', { bubbles: true }))
    })
  expect(await draft.textContent()).toBe('Draft only')
  expect(await note.textContent()).toContain('gleam speed')
  expect(await page.locator('#save').isEnabled()).toBe(true)
  for (const id of ['animate-shield', 'gleam-shield', 'gleam-word']) {
    await page
      .locator('#' + id)
      .evaluate((input: HTMLInputElement) => input.click())
  }
  expect(await draft.textContent()).toBe('0 B/s')
  expect(await note.textContent()).toContain('Turn on particles and gleam')
  expect(await built.textContent()).toBe(sample)
  await page.locator('#theme-toggle').click()
  expect(await panel.locator('#bar-note').textContent()).toContain('light mode')
}, 30_000)

it.each(['light', 'dark'] as const)(
  'uses the same %s page background for the designer and help',
  async colorScheme => {
    const page = await browser.newPage({ colorScheme, reducedMotion: 'reduce' })
    onTestFinished(() => page.close())
    const background = async (source: string) => {
      await page.setContent(source)
      return await page
        .locator('html')
        .evaluate(element => window.getComputedStyle(element).backgroundColor)
    }
    const expected = await background(help)
    expect(expected).not.toBe('rgba(0, 0, 0, 0)')
    expect(await background(html)).toBe(expected)
  },
)

it('uses the same generated header in the Designer and Help mockup', async () => {
  // Leave room for the Designer controls and both lines of header text.
  const page = await browser.newPage({
    reducedMotion: 'reduce',
    viewport: { width: 1500, height: 940 },
  })
  onTestFinished(() => page.close())
  await page.setContent(help)
  const mockup = page.locator('canvas.logo')
  const geometry = () =>
    page.locator('.help-preview .head').evaluate(head => {
      const logo = head
        .querySelector('canvas.logo:not([hidden]), .logo-slot:not([hidden])')!
        .getBoundingClientRect()
      const meta = head.querySelector('.meta')!.getBoundingClientRect()
      return [logo.width, logo.height, meta.left - logo.left, meta.height].map(
        Math.round,
      )
    })
  const expected = await geometry()
  const still = await mockup.getAttribute('style')
  const layout = await mockup.getAttribute('data-layout')

  await page.setContent(html)
  const generated = page.locator('#generated-header-logo')
  const editable = page.locator('#header-logo')
  await generated.waitFor({ state: 'visible' })
  expect(await generated.getAttribute('style')).toBe(still)
  expect(await generated.getAttribute('data-layout')).toBe(layout)
  expect(await geometry()).toEqual(expected)

  const columns = page.locator('#columns')
  const standardWidth = await columns.inputValue()
  await columns.selectOption('20', { force: true })
  expect(await editable.isVisible()).toBe(true)
  expect(await generated.isVisible()).toBe(false)
  expect(await geometry()).toEqual(expected)
  await columns.selectOption(standardWidth, { force: true })
  expect(await generated.isVisible()).toBe(true)
  const panel = page.locator('[data-panel="console-demo"]')
  const toggle = page.locator('#fallback-toggle')
  const details = panel.locator('.meta')
  const block = panel.locator('.unicode-block-logo')
  const compact = panel.locator('.compact-header')
  const status = await details.locator('div').innerText()
  expect(status).toMatch(/^v\S+ · no org · token disabled$/u)
  const styles = (selector: string) =>
    panel.locator(selector).evaluate(el => {
      const style = (part: string) =>
        window.getComputedStyle(el.querySelector(part)!)
      return [
        window.getComputedStyle(el).fontSize,
        style('.bad').color,
        style('.unset').color,
        style('b').fontWeight,
      ]
    })
  for (const width of [1500, 1280, 740, 500, 350]) {
    await page.setViewportSize({ width, height: 940 })
    await panel.scrollIntoViewIfNeeded()
    const before = await panel.boundingBox()
    const text = await details.boundingBox()
    await toggle.click()
    expect(await panel.boundingBox()).toEqual(before)
    expect(await details.boundingBox()).toEqual(text)
    const mark = (await block.boundingBox())!
    const frame = (await panel.locator('.preview-mark').boundingBox())!
    expect(mark.y + mark.height / 2).toBeCloseTo(frame.y + frame.height / 2, 0)
    expect(
      await panel
        .locator('.head')
        .evaluate(head => head.scrollWidth - head.clientWidth),
    ).toBe(0)
    await toggle.click()
    expect(await compact.isVisible()).toBe(true)
    expect(await compact.innerText()).toBe('socket --help · ' + status)
    expect(await styles('.compact-header')).toEqual(await styles('.meta'))
    expect(await panel.boundingBox()).toEqual(before)
    expect(
      await panel
        .locator('.head')
        .evaluate(head => head.scrollWidth - head.clientWidth),
    ).toBe(0)
    await toggle.click()
    expect(await generated.isVisible()).toBe(true)
    expect(await panel.boundingBox()).toEqual(before)
  }
}, 15_000)
