/* global HTMLInputElement HTMLCanvasElement SVGLinearGradientElement */

import assert from 'node:assert/strict'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'

import { chromium } from 'playwright'

import { headerShieldColumns } from '../../../../src/utils/terminal/header/art.mts'
import { designPath, prepareHeaderArtwork, readLogo } from '../artwork.mts'
import { parseDesign } from '../design.mts'
import { bundleHeaderClient } from '../help-preview.mts'
import { textMotionData } from '../text-motion.mts'

const output = new URL('../../../../build/designer/low-fi/', import.meta.url)
const designerUrl =
  process.argv[2] ?? 'https://socket-cli.localhost/designer/header.html#text'

const design = parseDesign(await readFile(designPath, 'utf8'))
const artwork = await prepareHeaderArtwork(await readLogo(), design)
const { boltSource, particles, sweep, timing, wordParticles } = textMotionData(
  design,
  artwork.fields,
  artwork.particles,
)
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({
    ignoreHTTPSErrors: true,
    reducedMotion: 'reduce',
  })
  await page.goto(designerUrl)
  await page.getByRole('img', { name: 'Socket text logo' }).waitFor()
  // Capture base colors so the animation preview never applies an effect twice.
  await page
    .locator('#animate-shield, #animate-word, #gleam-shield, #gleam-word')
    .evaluateAll(controls => {
      for (const control of controls) {
        if ((control as HTMLInputElement).checked) {
          ;(control as HTMLInputElement).click()
        }
      }
    })
  const wordShear = await page
    .locator('#word-gleam')
    .evaluate(
      (gradient: SVGLinearGradientElement) =>
        -gradient.gradientTransform.baseVal.getItem(0).matrix.c,
    )
  const lighting = await page
    .getByRole('img', { name: 'Socket text logo' })
    .evaluate((canvas: HTMLCanvasElement) =>
      JSON.parse(canvas.dataset['motionLighting']!),
    )
  const text = await page
    .getByRole('img', { name: 'Socket text logo' })
    .evaluate(
      (canvas: HTMLCanvasElement, sizes) => {
        const { height, width } = canvas
        const rgba = canvas
          .getContext('2d')!
          .getImageData(0, 0, width, height).data
        const columnWidth = Number(canvas.dataset['tileColumnWidth'])
        if (!columnWidth) {
          throw new Error('The preview is missing its tile width')
        }
        const rowHeight = height / 3
        const tiles = []
        const reconstructed = new Uint8ClampedArray(rgba.length)
        for (let row = 0; row < 3; row += 1) {
          for (let column = 0; column < width / columnWidth; column += 1) {
            const shield = column < sizes.shieldColumns
            const rows = shield ? 3 : 2
            for (let j = 0; j < rows; j += 1) {
              const top = Math.round((rowHeight * j) / rows)
              const y = row * rowHeight + top
              const h = Math.round((rowHeight * (j + 1)) / rows) - top
              for (let k = 0; k < 2; k += 1) {
                const w = columnWidth / 2
                const x = column * columnWidth + k * w
                const index =
                  4 * (Math.floor(y + h / 2) * width + Math.floor(x + w / 2))
                if (rgba[index + 3] === 0) {
                  continue
                }
                const color = Array.from(rgba.slice(index, index + 3))
                const kind = !shield
                  ? 'word'
                  : color.join() === '247,243,239'
                    ? 'bolt'
                    : 'shield'
                tiles.push({ x, y, w, h, color, kind })
                for (let py = y; py < y + h; py += 1) {
                  for (let px = x; px < x + w; px += 1) {
                    reconstructed.set([...color, 255], 4 * (py * width + px))
                  }
                }
              }
            }
          }
        }
        return {
          width,
          height,
          tiles,
          exact: reconstructed.every((v, i) => v === rgba[i]),
        }
      },
      { shieldColumns: headerShieldColumns },
    )
  assert(text.exact, 'The text tiles must reproduce the designer canvas')
  assert(
    text.tiles.some(tile => tile.kind === 'bolt'),
    'The text bolt is missing',
  )

  await mkdir(output, { recursive: true })
  const write = (name: string, value: unknown) =>
    writeFile(new URL(name, output), JSON.stringify(value))
  const copy = (name: string) =>
    copyFile(new URL(name, import.meta.url), new URL(name, output))
  await Promise.all([
    copy('index.html'),
    bundleHeaderClient('motion-preview/motion.mjs').then(code =>
      writeFile(new URL('motion.mjs', output), code),
    ),
    write('pixels.json', {
      width: text.width,
      height: text.height,
      tiles: text.tiles,
      timing,
      sourceMotion: {
        particles,
        wordParticles,
        sweep,
        boltSource,
        wordShear,
        lighting,
      },
    }),
  ])
  console.log(
    `Mapped ${particles.length} SVG particle tracks to ${text.tiles.length} text tiles.`,
  )
} finally {
  await browser.close()
}
