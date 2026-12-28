/// <reference lib="dom" />
/* global getComputedStyle */
// Capture the browser's five-pixel corners for the native terminal. Run this
// after changing the preview's command styles. The reference strip preserves
// the browser's actual spacing between keyboard focus and pointer hover.
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'

import { chromium } from 'playwright'
import sharp from 'sharp'

import { buildStandaloneHelp } from './help-preview.mts'
import {
  helpCornerKey,
  helpPalette,
  helpRowStyles,
} from '../../../src/utils/terminal/help/palette.mts'
import { optimizeLosslessPng } from '../../assets/codecs/oxipng.mts'

import { isMainModule } from '../../lib/is-main-module.mts'
import { runMain } from '../../lib/run-main.mts'

import type { ScriptMeta } from '../../lib/run-main.mts'

async function main(): Promise<void> {
  const reference = new URL('../../../test/fixtures/help/', import.meta.url)
  const assets = new URL(
    '../../../src/utils/terminal/help/row-corners.generated.json',
    import.meta.url,
  )
  const browser = await chromium.launch(
    process.env['CHROME_PATH']
      ? { executablePath: process.env['CHROME_PATH'] }
      : {},
  )
  try {
    const html = await buildStandaloneHelp()
    await fs.mkdir(reference, { recursive: true })
    const sheets = await Promise.all(
      (['dark', 'light'] as const).map(async colorScheme => {
        const styles = helpRowStyles(helpPalette[colorScheme])
        const corners: Record<string, string> = {}
        const page = await browser.newPage({
          viewport: { width: 1231, height: 900 },
          colorScheme,
          reducedMotion: 'reduce',
        })
        await page.setContent(html)
        await page.locator('#list > details > summary').nth(1).click()
        await page.keyboard.press('ArrowRight')
        const fix = page.locator('[data-cmd="fix"] > summary')
        const patch = page.locator('[data-cmd="patch"] > summary')
        // Measure the painted row without lettering. The native terminal draws its own glyphs.
        await page.addStyleTag({
          content: `
      #list { position:fixed; top:0; left:0; padding:0; width:940px; font:16.61px/16px Menlo; overflow:visible; max-height:none; background:var(--console-bg); }
      html,body,.help-preview.console-window,.help-preview .shell,.help-preview fieldset {
        background:transparent!important
      }
      .help-preview summary,.help-preview summary span { color:transparent!important }
    `,
        })
        async function corner(name: keyof typeof styles, row: typeof fix) {
          const key = await row.evaluate(el => {
            const style = getComputedStyle(el)
            // eslint-disable-next-line unicorn/consistent-function-scoping -- This callback runs in Chromium.
            const hex = (color: string) =>
              color.startsWith('rgba')
                ? ''
                : '#' +
                  color
                    .match(/\d+/g)!
                    .map(value => Number(value).toString(16).padStart(2, '0'))
                    .join('')
            return (
              hex(style.backgroundColor) +
              '/' +
              (style.outlineStyle === 'solid' ? hex(style.outlineColor) : '')
            )
          })
          assert.equal(
            key,
            helpCornerKey(...styles[name]),
            colorScheme + ' ' + name,
          )
          await row.scrollIntoViewIfNeeded()
          const bounds = (await row.boundingBox())!
          const png = await page.screenshot({
            clip: {
              x: Math.round(bounds.x),
              y: Math.round(bounds.y),
              width: 6,
              height: 6,
            },
          })
          corners[key] = (
            await sharp(png).ensureAlpha().raw().toBuffer()
          ).toString('base64')
        }
        await patch.hover()
        const first = (await fix.boundingBox())!
        const last = (await patch.boundingBox())!
        const strip = await page.screenshot({
          clip: {
            x: Math.round(first.x),
            y: Math.round(first.y),
            width: Math.round(first.width),
            height: Math.round(last.y + last.height - first.y),
          },
        })
        await fs.writeFile(
          new URL(colorScheme + '.png', reference),
          await optimizeLosslessPng(strip),
        )
        await corner(
          'selected',
          page.locator('#list > details[open] > summary'),
        )
        await corner('focus', fix)
        await corner('hover', patch)
        await fix.hover()
        await corner('hoverFocus', fix)
        await page.keyboard.press('Enter')
        await corner('open', fix)
        // The gray section and its open command use separate corner tiles.
        await page.keyboard.press('Enter')
        const deprecated = page.locator('#list > [data-deprecated]')
        const heading = deprecated.locator(':scope > summary')
        await heading.click()
        await corner('deprecated', heading)
        const command = deprecated.locator('[data-cmd] > summary').first()
        await command.click()
        await corner('deprecatedOpen', command)
        for (const [name, pair] of Object.entries(styles)) {
          assert.ok(
            corners[helpCornerKey(...pair)],
            'Missing Help artwork for ' + colorScheme + ' ' + name,
          )
        }
        await page.close()
        return corners
      }),
    )
    await fs.writeFile(
      assets,
      JSON.stringify(Object.assign({}, ...sheets), null, 2) + '\n',
    )
  } finally {
    await browser.close()
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'captures the browser preview corners for the native Help screen',
  help: 'Usage: node scripts/refresh/header/command-rows.mts',
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
