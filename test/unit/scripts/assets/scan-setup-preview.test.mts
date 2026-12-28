/// <reference lib="dom" />
/* global HTMLButtonElement, HTMLElement, KeyframeEffect, getComputedStyle */

import { readFile } from 'node:fs/promises'

import { expect, it } from 'vitest'

import { buildStandaloneHelp } from '../../../../scripts/refresh/header/help-preview.mts'
import { buildLoginPreview } from '../../../../scripts/refresh/header/login-preview.mts'
import { renderPreviewJson } from '../../../../scripts/refresh/header/preview-json.mjs'
import { acceptsGzip } from '../../../../scripts/refresh/header/preview-sheet.mts'
import { buildScanSetupPreview } from '../../../../scripts/refresh/header/scan-setup-preview.mts'
import {
  previewMenu,
  reportPage,
} from '../../../../scripts/refresh/header/serve-editor.mts'
import { servePreviews } from '../../../../scripts/test/preview-server.mts'
import {
  compactPng,
  sheetPatch,
} from '../../../../src/utils/terminal/header/art.mts'
import { sheetUrl } from '../../../../src/utils/terminal/header/sheet.mts'
import sprites from '../../../../src/utils/terminal/header/sprites.generated.json' with {
  type: 'json',
}
import { createPreviewBrowser } from '../../../lib/termless/preview-browser.mts'
import {
  capturedRows,
  checkMintFocus,
  checkStartChoice,
} from '../../../lib/termless/preview-choices.mts'

const openPage = createPreviewBrowser()

async function setupPages() {
  const setup = reportPage('build', 'scan setup')
  const login = reportPage('build', 'login')
  const help = reportPage('build', 'help')
  const pages = [setup, login, help]
  const contents = await Promise.all([
    buildScanSetupPreview(),
    buildLoginPreview(),
    buildStandaloneHelp(),
  ])
  return new Map(
    pages.map((route, i) => [
      route.path,
      contents[i]!.replace(
        '<body>',
        () => '<body>' + previewMenu(pages, [], route),
      ),
    ]),
  )
}

const pagesReady = setupPages()

async function openSetup() {
  const [page, origin] = await Promise.all([
    openPage({
      reducedMotion: 'reduce',
      viewport: { width: 1160, height: 780 },
    }),
    pagesReady.then(servePreviews),
  ])
  page.context().setDefaultTimeout(4000)
  await page.goto(origin + '/preview/command/scan/setup.html')
  return { page, origin }
}

it('compresses preview pages only for browsers that accept gzip', () => {
  expect(acceptsGzip()).toBe(false)
  expect(acceptsGzip('br, gzip;q=0, *')).toBe(false)
  expect(acceptsGzip('gzip;q=0.00')).toBe(false)
  expect(acceptsGzip('br, gzip, deflate')).toBe(true)
  expect(acceptsGzip('GZip; q=0.25')).toBe(true)
})

it('shares the original sheets and loads them only for moving headers', async () => {
  const { origin, page } = await openSetup()
  const image = await readFile(sheetUrl)
  const encoded = image.toString('base64')
  const setup = (await pagesReady).get('/preview/command/scan/setup.html')!
  expect(setup.includes(encoded)).toBe(true)
  const masks = page.locator('#header-masks')
  expect(await masks.textContent()).toBe('')
  const maskUrl = await masks.getAttribute('data-src')
  expect(maskUrl).toMatch(/^\/preview\/sheet-[a-f0-9]+\.json$/u)
  const sheet = page.locator('#header-sheet')
  expect(await sheet.textContent()).toBe('')
  const small = await sheet.getAttribute('data-compact')
  const full = await sheet.getAttribute('data-full')
  expect(small).toMatch(/^\/preview\/sheet-[a-f0-9]+\.png$/u)
  expect(full).not.toBe(small)
  expect(
    await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .some(entry => entry.name.includes('/preview/sheet-')),
    ),
  ).toBe(false)
  await page.locator('#version-toggle').click()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  expect(
    await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .some(entry => entry.name.includes('/preview/sheet-')),
    ),
  ).toBe(false)
  // Hold the masks until the PNG arrives, as on a partial cache hit.
  let resume!: () => void
  const gate = new Promise<void>(resolve => {
    resume = resolve
  })
  await page.route(origin + maskUrl, async route => {
    await gate
    await route.continue()
  })
  const response = page.waitForResponse(origin + small)
  const data = page.waitForResponse(origin + maskUrl)
  await page.locator('#version-toggle').click()
  const compact = await response
  await compact.finished()
  const logo = page.locator('canvas.logo')
  const background = () =>
    logo.evaluate(el => (el as HTMLElement).style.backgroundImage)
  const pending = await background()
  resume()
  expect(pending).not.toBe('none')
  const linked = await data
  await expect.poll(background).toBe('none')
  expect(linked.headers()['cache-control']).toContain('immutable')
  expect(linked.headers()['content-type']).toBe('application/json')
  expect(linked.headers()['content-encoding']).toBe('gzip')
  expect(linked.headers()['vary']).toBe('Accept-Encoding')
  const plain = await page.request.get(origin + maskUrl, {
    headers: { 'Accept-Encoding': 'gzip;q=0' },
  })
  expect(plain.headers()['content-encoding']).toBeUndefined()
  expect(await plain.text()).toBe(await linked.text())
  expect(setup.includes(await linked.text())).toBe(true)
  expect(compact.headers()['cache-control']).toContain('immutable')
  const expected = compactPng(encoded, sheetPatch(sprites.crops, 60)!)
  expect((await compact.body()).equals(Buffer.from(expected, 'base64'))).toBe(
    true,
  )
  const large = await page.request.get(origin + full)
  expect(large.headers()['content-type']).toBe('image/png')
  expect((await large.body()).equals(image)).toBe(true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(origin + '/preview/command/login.html')
  expect(await sheet.getAttribute('data-compact')).toBe(small)
  expect(await sheet.getAttribute('data-full')).toBe(full)
})

it('keeps the version on menu visits, Back and other tabs without losing an answer', async () => {
  const { origin, page } = await openSetup()
  const toggle = page.locator('#version-toggle')
  const other = await page.context().newPage()
  await other.goto(origin + '/preview/command/login.html')
  const otherToggle = other.locator('#version-toggle')
  expect(await toggle.textContent()).toBe('ver2')
  await toggle.click()
  await expect.poll(() => otherToggle.textContent()).toBe('ver1')
  const rows = await capturedRows(page, 'termless.npm-scan-setup.menu')
  const prompt = rows.findIndex(row => row.startsWith('? Which'))
  expect(await page.locator('#setup-intro').innerText()).toBe(
    rows.slice(2, prompt).join('\n').replace('<NATIVE_FIXTURE>', '~').trimEnd(),
  )
  expect(await page.locator('#setup-command').innerText()).toBe(
    rows[prompt]!.slice(2),
  )
  expect(
    await page
      .getByRole('radio')
      .allInnerTexts()
      .then(labels => labels.map(label => label.trim())),
  ).toEqual(rows.slice(prompt + 1, prompt + 4).map(row => row.trim()))
  expect(await page.getByRole('button', { name: 'Cancel' }).isVisible()).toBe(
    false,
  )
  await page.keyboard.press('ArrowUp')
  expect(
    await page.getByRole('radio', { checked: true }).innerText(),
  ).toContain('(cancel)')
  await toggle.click()
  expect(await page.locator(':focus').innerText()).toContain(
    'socket scan create',
  )
  await toggle.click()
  await page.getByRole('button', { name: 'Preview menu' }).click()
  await page.getByRole('link', { name: 'socket login' }).click()
  await page.waitForURL('**/login.html')
  expect(await toggle.textContent()).toBe('ver1')
  await toggle.click()
  await page.goBack()
  await expect.poll(() => toggle.textContent()).toBe('ver2')
  await page.getByRole('radio', { name: 'socket scan github' }).click()
  await expect.poll(() => otherToggle.textContent()).toBe('ver2')
  await otherToggle.click()
  await expect.poll(() => toggle.textContent()).toBe('ver1')
  expect(
    await page.getByRole('radio', { checked: true }).innerText(),
  ).toContain('socket scan github')
  await page.keyboard.press('Enter')
  expect(await page.locator('.setup-question:visible').innerText()).toContain(
    '--all',
  )
  const radios = page.getByRole('radio')
  expect(await radios.count()).toBe(3)
  expect(
    await page.getByRole('radio', { checked: true }).innerText(),
  ).toContain('(leave default)')
  await toggle.click()
  expect(await page.locator('.setup-question:visible').innerText()).toBe(
    'Scan all GitHub repos by default?',
  )
  expect(await radios.count()).toBe(2)
  expect(
    await page.getByRole('radio', { checked: true }).innerText(),
  ).toContain('no (default)')
  expect(
    await page.locator('[data-step="all"] .setup-hint code').innerText(),
  ).toBe('no')
  await page.keyboard.press('ArrowDown')
  expect(
    await page.getByRole('radio', { checked: true }).innerText(),
  ).toContain('yes')
  await toggle.click()
  expect(
    await page.getByRole('radio', { checked: true }).innerText(),
  ).toContain('yes')
}, 20_000)

it('keeps focus on preview controls during a version change from another tab', async () => {
  const { origin, page } = await openSetup()
  const help = await page.context().newPage()
  await help.goto(origin + '/preview/command/help.html')
  const login = await page.context().newPage()
  await login.goto(origin + '/preview/command/login.html#pick')
  const previews = [help, login]
  await Promise.all(previews.map(tab => tab.locator('#theme-toggle').focus()))
  await page.locator('#version-toggle').click()
  await Promise.all(
    previews.map(async tab => {
      await expect
        .poll(() => tab.locator('#version-toggle').textContent())
        .toBe('ver1')
      expect(
        await tab
          .locator('#theme-toggle')
          .evaluate(el => el === el.ownerDocument.activeElement),
      ).toBe(true)
    }),
  )
}, 15_000)

it('closes the menu before quitting setup or login', async () => {
  const { origin, page } = await openSetup()
  const login = await page.context().newPage()
  await login.goto(origin + '/preview/command/login.html')
  await Promise.all(
    [page, login].map(async tab => {
      await tab.getByRole('button', { name: 'Preview menu' }).click()
      const menu = tab.locator('#preview-links')
      expect(await menu.isVisible()).toBe(true)
      await tab.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      expect(await tab.locator('#view').isVisible()).toBe(true)
    }),
  )
}, 15_000)

it('updates the review when switching between npm and native defaults', async () => {
  const { page } = await openSetup()
  const version = page.locator('#version-toggle')
  const enter = () => page.keyboard.press('Enter')
  const config = async () =>
    JSON.parse(await page.locator('#setup-defaults').innerText()).defaults.scan
      .create
  await version.click()
  await enter()
  await enter()
  await enter()
  await enter()
  await page.keyboard.press('ArrowDown')
  expect(
    await page.getByRole('radio', { checked: true }).innerText(),
  ).toContain('no')
  await enter()
  await enter()
  expect((await config()).autoManifest).toBe(false)
  await version.click()
  expect(await config()).not.toHaveProperty('autoManifest')
  await version.click()
  expect((await config()).autoManifest).toBe(false)
  await version.click()
  const back = page.getByRole('button', { name: 'Back' })
  await back.click()
  await back.click()
  await page.getByRole('radio', { name: 'yes' }).click()
  await page.getByRole('radio', { name: 'no (default)' }).click()
  await version.click()
  expect(
    await page.getByRole('radio', { checked: true }).innerText(),
  ).toContain('(leave default)')
}, 15_000)

it('edits local defaults, omits unset fields and resets after review', async () => {
  const { page } = await openSetup()
  const enter = () => page.keyboard.press('Enter')
  const input = page.getByRole('textbox')
  await enter()
  await page.keyboard.type('query')
  expect(await input.inputValue()).toBe('query')
  expect(await page.locator('.keys').innerText()).not.toContain('q/')
  await enter()
  await input.fill('')
  await enter()
  await input.fill('release')
  await enter()
  const radios = page.getByRole('radio')
  const selected = page.getByRole('radio', { checked: true })
  expect(await radios.count()).toBe(2)
  expect(await selected.innerText()).toContain('no (default)')
  const hint = page.locator('[data-step="autoManifest"] .setup-hint')
  expect(await hint.locator('code').allTextContents()).toEqual([
    'yes',
    'socket manifest auto',
  ])
  const hintBox = (await hint.boundingBox())!
  expect(hintBox.y + hintBox.height).toBeLessThan(
    (await selected.boundingBox())!.y,
  )
  await page.keyboard.press('ArrowUp')
  await enter()
  expect(await radios.count()).toBe(2)
  expect(await selected.innerText()).toContain('no (default)')
  await enter()
  const json = page.locator('#setup-defaults')
  expect(JSON.parse(await json.innerText())).toEqual({
    defaults: {
      scan: {
        create: { repo: 'query', branch: 'release', autoManifest: true },
      },
    },
  })
  const finish = page.getByRole('button', { name: 'Finish' })
  const box = (await finish.boundingBox())!
  expect(box.y + box.height).toBeLessThan(
    (await page.locator('.keys').boundingBox())!.y,
  )
  await finish.click()
  expect(await json.isHidden()).toBe(true)
  expect(await page.locator('#setup-divider').isHidden()).toBe(true)
  expect(await page.locator('#setup-result').innerText()).toContain(
    'Preview complete. No files changed.',
  )
  await page.getByRole('button', { name: 'Reset Mockup' }).click()
  await enter()
  expect(await input.inputValue()).toBe('demo-app')
  await page.keyboard.press('Escape')
  await page.locator('#again').click()
  expect(await page.getByRole('radio').count()).toBe(2)
  await page.keyboard.press('ArrowUp')
  expect(
    await page.getByRole('radio', { checked: true }).innerText(),
  ).toContain('socket scan github')
  await page.keyboard.press('ArrowDown')
  expect(
    await page.getByRole('radio', { checked: true }).innerText(),
  ).toContain('socket scan create')
  const surface = page.locator(
    '.preview-choice-pane:has(:focus) .preview-choice-surface',
  )
  await checkMintFocus(surface)
  await page.keyboard.press('ArrowRight')
  expect(await page.locator(':focus').innerText()).toContain(
    'socket scan github',
  )
  await page.keyboard.press('ArrowLeft')
  expect(await page.locator(':focus').innerText()).toContain(
    'socket scan create',
  )
  await page.keyboard.press('Tab')
  expect(await page.locator(':focus').innerText()).toBe('Begin')
  await checkMintFocus(page.locator(':focus'))
  expect(await page.getByRole('button', { name: 'Cancel' }).count()).toBe(0)
  await page.keyboard.press('Escape')
  expect(await page.locator('#again').isVisible()).toBe(true)
  expect(await json.isVisible()).toBe(false)
}, 15_000)

it('skips the repos field when all repos are selected, even after going back', async () => {
  const { page } = await openSetup()
  await page.setViewportSize({ width: 540, height: 720 })
  await page.locator('#theme-toggle').click()
  const next = () => page.getByRole('button', { name: 'Next' }).click()
  const back = () => page.getByRole('button', { name: 'Back' }).click()
  const github = page.getByRole('radio', { name: 'socket scan github' })
  await github.click()
  await github.locator('..').getByRole('button', { name: 'Begin' }).click()
  const progress = page.locator('#setup-progress')
  expect(await progress.innerText()).toContain('Step 1 of 5')
  await page.keyboard.press('ArrowDown')
  expect(await progress.innerText()).toContain('Step 1 of 4')
  await page.keyboard.press('ArrowUp')
  expect(await progress.innerText()).toContain('Step 1 of 5')
  await next()
  await page.getByRole('textbox').fill('old-repo')
  await back()
  await page.getByRole('radio', { name: 'yes' }).click()
  expect(await progress.innerText()).toContain('Step 1 of 4')
  await next()
  expect(await progress.innerText()).toContain('Step 2 of 4')
  expect(await page.getByRole('textbox').inputValue()).toBe(
    'https://api.github.com',
  )
  await back()
  expect(
    await page.getByRole('radio', { name: 'yes', checked: true }).isVisible(),
  ).toBe(true)
  await next()
  await next()
  await page.getByRole('textbox').fill('acme-labs')
  await next()
  expect(JSON.parse(await page.locator('#setup-defaults').innerText())).toEqual(
    { defaults: { scan: { github: { all: true, orgGithub: 'acme-labs' } } } },
  )
  await page.getByRole('radio', { name: 'no' }).click()
  await page.getByRole('button', { name: 'Finish' }).click()
  expect(await page.locator('#setup-defaults').isHidden()).toBe(true)
  expect(await page.locator('#setup-result').innerText()).toContain(
    'Setup canceled.',
  )
}, 15_000)

it('gives the opening choices room and animates only the pane height', async () => {
  const { page } = await openSetup()
  const radio = page.getByRole('radio', { name: 'socket scan github' })
  const local = page.getByRole('radio', { name: 'socket scan create' })
  const expanded = await checkStartChoice(local, 'Begin')
  await radio.click()
  expect(await checkStartChoice(radio, 'Begin')).toBeCloseTo(expanded, 0)
  await local.click()
  const padding = () =>
    radio.evaluate(el => Number.parseFloat(getComputedStyle(el).paddingTop))
  const roomy = await padding()
  await page.setViewportSize({ width: 390, height: 568 })
  await expect.poll(padding).toBeLessThan(roomy)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const animated = await radio.evaluate(el => {
    const pane = el.parentElement!
    ;(el as HTMLButtonElement).click()
    return pane.getAnimations({ subtree: true }).map(({ effect }) => ({
      duration: effect?.getTiming().duration,
      keys: Object.keys((effect as KeyframeEffect).getKeyframes()[0]!),
    }))
  })
  expect(animated).toEqual([
    {
      duration: 140,
      keys: expect.arrayContaining(['height']),
    },
  ])
  expect(animated[0]?.keys).not.toContain('translate')
  expect(animated[0]?.keys).not.toContain('transform')
  await radio.evaluate(async el => {
    await Promise.all(
      el.parentElement!.getAnimations().map(animation => animation.finished),
    )
  })
  expect(await checkStartChoice(radio, 'Begin')).toBeLessThan(expanded)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(
    await local.evaluate(el => {
      ;(el as HTMLButtonElement).click()
      return el.parentElement!.getAnimations({ subtree: true }).length
    }),
  ).toBe(0)
})

it('highlights mixed arrays and nested objects in both themes without changing the JSON', async () => {
  const { page } = await openSetup()
  const pane = page.locator('#setup-defaults')
  const source = String.raw`{
  "items" : [
    "false", "null", "12", null, false, true, -0, 23, -0.25, 6.02e+23, 1E-9,
    [9007199254740993, [null, {"value": "\u2603"}]],
    {"true": ["[]{}:,", {"a\"b" : "x\\y", "empty": ""}]}, [], {}
  ]
}`
  await pane.evaluate(renderPreviewJson, source)
  await pane.evaluate(el => el.removeAttribute('hidden'))
  expect(await pane.textContent()).toBe(source)
  const values = (type: string) =>
    pane.locator('.json-' + type).allTextContents()
  expect(await values('key')).toEqual([
    '"items"',
    '"value"',
    '"true"',
    '"a\\"b"',
    '"empty"',
  ])
  expect(await values('string')).toEqual([
    '"false"',
    '"null"',
    '"12"',
    '"\\u2603"',
    '"[]{}:,"',
    '"x\\\\y"',
    '""',
  ])
  expect(await values('number')).toEqual([
    '-0',
    '23',
    '-0.25',
    '6.02e+23',
    '1E-9',
    '9007199254740993',
  ])
  expect(await values('boolean')).toEqual(['false', 'true'])
  expect(await values('null')).toEqual(['null', 'null'])

  const colors = () =>
    pane.evaluate(el => {
      const color = (type: string) =>
        getComputedStyle(el.querySelector('.json-' + type)!).color
      return {
        theme: el.ownerDocument.documentElement.dataset['theme'],
        punctuation: getComputedStyle(el).color,
        key: color('key'),
        string: color('string'),
        number: color('number'),
        boolean: color('boolean'),
        null: color('null'),
      }
    })
  const first = await colors()
  await page.locator('#theme-toggle').click()
  const second = await colors()
  expect(second.theme).not.toBe(first.theme)
  for (const result of [first, second]) {
    expect(result).toEqual({
      theme: expect.stringMatching(/^(?:dark|light)$/u),
      punctuation: 'rgb(203, 201, 208)',
      key:
        result.theme === 'dark' ? 'rgb(227, 193, 255)' : 'rgb(127, 180, 223)',
      string: 'rgb(146, 219, 210)',
      number: 'rgb(166, 188, 208)',
      boolean: 'rgb(255, 163, 92)',
      null: 'rgb(187, 179, 190)',
    })
  }
  expect(await pane.textContent()).toBe(source)
})

it('resizes the JSON pane and keeps highlighted values safe to copy', async () => {
  const { page } = await openSetup()
  const repo = String.raw`demo"\<em>true</em>`
  const review = async () => {
    await page.getByRole('button', { name: 'Begin' }).click()
    await page.getByRole('textbox').fill(repo)
    const next = page.getByRole('button', { name: 'Next', exact: true })
    await next.click()
    await next.click()
    await next.click()
    await page.getByRole('radio', { name: 'yes' }).click()
    await next.click()
    await next.click()
  }
  await review()
  const json = page.locator('#setup-defaults')
  expect(await json.locator('em').count()).toBe(0)
  expect(await json.locator('.json-boolean').innerText()).toBe('true')
  expect(await json.locator('.json-key').first().innerText()).toBe('"defaults"')
  expect(await json.locator('.json-string').first().innerText()).toBe(
    JSON.stringify(repo),
  )
  const content = await json.innerText()
  expect(JSON.parse(content).defaults.scan.create.repo).toBe(repo)
  const divider = page.getByRole('separator', {
    name: 'Resize scan setup and JSON preview',
  })
  const box = (await divider.boundingBox())!
  const width = async () => (await json.boundingBox())!.width
  const original = await width()
  await page.mouse.move(box.x + box.width / 2, box.y + 10)
  await page.mouse.down()
  await page.mouse.move(box.x - 100, box.y + 10)
  await page.mouse.up()
  const wider = await width()
  expect(wider).toBeGreaterThan(original + 90)
  await divider.press('Control+Enter')
  expect(await width()).toBe(wider)
  await divider.press('ArrowRight')
  expect(await width()).toBeLessThan(wider)
  const saved = await width()
  await page.reload()
  await review()
  expect(await width()).toBeCloseTo(saved, 0)
  await page.getByRole('button', { name: 'Reset layout' }).click()
  expect(await width()).toBeCloseTo(original, 0)
  await page.setViewportSize({ width: 390, height: 700 })
  await divider.waitFor({ state: 'hidden' })
  expect(await json.innerText()).toBe(content)
  expect(await json.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
}, 15_000)
