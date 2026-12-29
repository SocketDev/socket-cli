/// <reference lib="dom" />
/* global document, getComputedStyle, HTMLElement, window */
import { isBuiltin } from 'node:module'

import { expect, it, vi } from 'vitest'

import { buildLoginPreview } from '../../../../scripts/refresh/header/login-preview.mts'
import { servePreviews } from '../../../../scripts/test/preview-server.mts'
import { testFrames } from '../../../../scripts/test/termless/renderer.mts'
import { createPreviewBrowser } from '../../../lib/termless/preview-browser.mts'
import {
  capturedRows,
  checkMintFocus,
  checkStartChoice,
} from '../../../lib/termless/preview-choices.mts'

import type { Locator, Page } from 'playwright'

const openPage = createPreviewBrowser()
const loginPreview = buildLoginPreview()

const rowFill = (row: Locator) =>
  row.evaluate(element => {
    const style = getComputedStyle(element)
    const pane = element.parentElement!
    const surface = pane.querySelector('.preview-choice-surface')!
    return pane.querySelector('#login-continue:not([hidden])')
      ? getComputedStyle(surface).backgroundColor
      : style.backgroundColor
  })

const textColor = (locator: Locator) =>
  locator.evaluate(element => getComputedStyle(element).color)

// The button posts the result and closes its own tab. Chrome can report
// that close before Playwright finishes the click. Require both the close
// here and the expected result in the opener at each call site.
async function finishApproval(button: Locator) {
  await Promise.all([
    button.page().waitForEvent('close'),
    button.click({ noWaitAfter: true }).catch((error: unknown) => {
      if (
        !(error instanceof Error) ||
        !error.message.includes(
          'Target page, context or browser has been closed',
        )
      ) {
        throw error
      }
    }),
  ])
}

// Compare the four visible lines with the real npm prompt, including the
// cursor, the indent on the other choice and the hint that goes away on move.
async function compareNpmLogin(page: Page, scope: 'read' | 'scan') {
  const captured = (
    await capturedRows(page, 'tui.npm.login-access.' + scope)
  ).filter(Boolean)
  const { lines, tops } = await page
    .locator('#login-prompt')
    .evaluate(prompt => {
      const question = prompt.querySelector<HTMLElement>('#login-question')!
      const rows = [...prompt.querySelectorAll<HTMLElement>('[role="radio"]')]
      const visible = rows.flatMap(row =>
        [...row.querySelectorAll<HTMLElement>('.preview-choice-detail')].filter(
          el => el.checkVisibility(),
        ),
      )
      const lines = [
        getComputedStyle(question, '::before').content.split('"')[1] +
          question.innerText,
        ...rows.map(row => {
          const mark = row.querySelector<HTMLElement>('.preview-choice-mark')!
          const label = row.querySelector<HTMLElement>('[id]')!
          return (
            (mark.checkVisibility({ visibilityProperty: true })
              ? mark.innerText
              : ' ') +
            ' ' +
            label.innerText
          )
        }),
        ...visible.map(el => el.innerText),
      ]
      const tops = [question, ...rows, ...visible].map(el =>
        Math.round(
          (el.getBoundingClientRect().top -
            question.getBoundingClientRect().top) /
            question.offsetHeight,
        ),
      )
      return { lines, tops }
    })
  expect(lines).toEqual(captured)
  expect(tops).toEqual([0, 1, 2, 3])
}

const rgb = (rgba: number[]) => 'rgb(' + rgba.slice(0, 3).join(', ') + ')'

// Compare what Chromium and OpenTUI actually drew. Neither side contacts Socket.
async function compareLoginScreen(page: Page, appearance: 'dark' | 'light') {
  const { BoxRenderable } = await import('@opentui/core')
  const { createTestRenderer } = await import('@opentui/core/testing')
  const { mountLoginPanel } = await import('../../../../src/sea/login.mts')
  const pipeListeners = process.listeners('SIGPIPE')
  await using native = await createTestRenderer({
    ...testFrames,
    width: 100,
    height: 26,
    useMouse: true,
  })
  expect(process.listeners('SIGPIPE')).toEqual(pipeListeners)
  const panel = new BoxRenderable(native.renderer.root.ctx, {
    width: '100%',
    height: '100%',
    flexDirection: 'column',
  })
  native.renderer.root.add(panel)
  let approve!: (result: { org: string }) => void
  const approval = new Promise<{ org: string }>(resolve => {
    approve = resolve
  })
  const signInUrl = 'https://example.org/sign-in'
  const signIn = vi.fn(
    (_access: string, _signal: AbortSignal, showUrl: (url: string) => void) => {
      showUrl(signInUrl)
      return approval
    },
  )
  const finish = vi.fn()
  mountLoginPanel(native.renderer, panel, { appearance }, signIn, finish)
  await native.flush()
  const prompt = page.locator('#login-prompt')
  const lines = (await prompt.innerText())
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
  const frame = native.captureCharFrame()
  for (const line of lines) {
    expect(frame).toContain(line)
  }
  const selected = page.getByRole('radio', { checked: true })
  async function checkChoice(row: Locator, chosen: boolean) {
    const label = await row.locator('[id]').first().innerText()
    const span = native
      .captureSpans()
      .lines.flatMap(line => line.spans)
      .find(part => part.text.includes(label))
    expect(span).toBeDefined()
    expect(span!.text.includes('❯ ')).toBe(chosen)
    const [fg, bg] = await row.evaluate(element => {
      const style = getComputedStyle(element)
      const pane = element.parentElement!
      const surface = pane.querySelector('.preview-choice-surface')!
      const fill = pane.querySelector('#login-continue:not([hidden])')
        ? getComputedStyle(surface).backgroundColor
        : style.backgroundColor
      return [style.color, fill]
    })
    expect(rgb(span!.fg.toInts())).toBe(fg)
    expect(rgb(span!.bg.toInts())).toBe(bg)
  }
  await checkChoice(selected, true)
  const other = page.getByRole('radio', { checked: false })
  const scanRow = frame
    .split('\n')
    .findIndex(line => line.includes('Upload and compare scans'))
  expect(scanRow).toBeGreaterThanOrEqual(0)
  await other.hover()
  await native.mockMouse.moveTo(3, scanRow)
  await page.mouse.down()
  await native.mockMouse.pressDown(3, scanRow)
  await native.flush()
  await checkChoice(selected, true)
  await checkChoice(other, false)
  const scans = appearance === 'light'
  if (!scans) {
    await page.mouse.move(2, 2)
  }
  await page.mouse.up()
  await native.mockMouse.release(3, scans ? scanRow : 0)
  await native.flush()
  await checkChoice(selected, true)
  native.mockInput.pressEnter()
  const pending = await native.waitForFrame(value =>
    value.includes('Waiting for approval…'),
  )
  expect(pending.split('\n').map(line => line.trim())).toContain(signInUrl)
  expect(pending).toContain('q/esc Cancel')
  native.mockInput.pressArrow('down')
  native.mockInput.pressEnter()
  const [tab] = await Promise.all([
    page.waitForEvent('popup'),
    selected.press('Enter'),
  ])
  const spans = native.captureSpans().lines.flatMap(line => line.spans)
  const answers = await page.getByRole('radio').evaluateAll(rows =>
    rows.map(row => ({
      label: (row as HTMLElement).innerText.split('\n')[0]!.trim(),
      color: getComputedStyle(row).color,
      fill: getComputedStyle(row).backgroundColor,
    })),
  )
  expect(answers).toHaveLength(2)
  for (const { color, fill, label } of answers) {
    const span = spans.find(part => part.text.includes(label))
    expect(span, label).toBeDefined()
    expect(rgb(span!.fg.toInts())).toBe(color)
    expect(rgb(span!.bg.toInts())).toBe(
      fill === 'rgba(0, 0, 0, 0)' ? 'rgb(24, 24, 27)' : fill,
    )
  }
  await finishApproval(tab.getByRole('button', { name: 'Authorize' }))
  await page.locator('#login-result-text').waitFor()
  approve({ org: 'acme-corp' })
  const result = await native.waitForFrame(value =>
    value.includes('Signed in to'),
  )
  expect(signIn).toHaveBeenCalledExactlyOnceWith(
    scans ? 'scan' : 'read',
    expect.anything(),
    expect.any(Function),
  )
  expect(result).toContain(await page.locator('#login-result-text').innerText())
  expect(result).toContain(await page.locator('#login-result-hint').innerText())
  expect(result).toContain('q/esc Quit')
  expect(result).not.toContain(signInUrl)
  native.mockInput.pressKey('q')
  expect(finish).toHaveBeenCalledWith({ org: 'acme-corp' })
}

it('uses the shared themes, focus, and legend in the login choices', async () => {
  const url = await servePreviews(new Map([['/', await loginPreview]]))

  const checks = [
    { colorScheme: 'dark', background: 'rgb(41, 32, 46)' },
    { colorScheme: 'light', background: 'rgb(35, 46, 57)' },
  ] as const
  await Promise.all(
    checks.map(async ({ background, colorScheme }) => {
      const page = await openPage({
        colorScheme,
        reducedMotion: 'reduce',
        viewport: { width: colorScheme === 'light' ? 540 : 1200, height: 720 },
      })
      try {
        await page.goto(url + '#callouts')
        const examples = page.locator('#login-examples')
        expect(await examples.isVisible()).toBe(true)
        expect(await examples.locator('.login-note').count()).toBe(4)
        await examples
          .getByRole('link', { name: 'Back to sign-in' })
          .press('Enter')
        const choices = page.getByRole('radiogroup', { name: 'Access level?' })
        await choices.waitFor()
        expect(await examples.isVisible()).toBe(false)
        const readOnly = page.getByRole('radio', {
          name: 'Read alerts, packages, and threats',
          exact: true,
        })
        const scans = page.getByRole('radio', {
          name: 'Upload and compare scans',
        })
        const openBrowser = page.getByRole('button', {
          name: 'Continue in browser',
          exact: true,
        })
        const questionBox = (await page
          .locator('#login-question')
          .boundingBox())!
        const choicesBox = (await choices.boundingBox())!
        expect(choicesBox.y - questionBox.y - questionBox.height).toBeCloseTo(
          questionBox.height / 2,
          1,
        )
        await checkStartChoice(readOnly, 'Continue in browser')
        expect(await readOnly.getAttribute('aria-checked')).toBe('true')
        await readOnly.focus()
        expect(await rowFill(readOnly)).toBe(background)
        const marker = readOnly.locator('.preview-choice-mark')
        const mint = 'rgb(146, 219, 210)'
        const selected = await textColor(readOnly)
        expect(selected).not.toBe(mint)
        expect(await textColor(marker)).toBe(selected)
        await scans.hover()
        expect(await textColor(scans)).toBe(mint)
        const scanMarker = scans.locator('.preview-choice-mark')
        await page.mouse.down()
        expect(await textColor(scans)).toBe(selected)
        expect(await rowFill(scans)).toBe(
          colorScheme === 'light' ? 'rgb(58, 74, 88)' : 'rgb(75, 62, 84)',
        )
        expect(await rowFill(readOnly)).toBe(background)
        expect(await readOnly.getAttribute('aria-checked')).toBe('true')
        expect(await marker.isVisible()).toBe(true)
        expect(await scanMarker.isVisible()).toBe(false)
        await page.mouse.move(2, 2)
        await page.mouse.up()
        expect(await readOnly.getAttribute('aria-checked')).toBe('true')
        expect(await rowFill(scans)).toBe('rgba(0, 0, 0, 0)')
        await scans.click()
        expect(await scanMarker.isVisible()).toBe(true)
        expect(await marker.isVisible()).toBe(false)
        await scans.press('ArrowUp')
        await readOnly.press('ArrowDown')
        expect(
          await page.locator('.keys [data-pressed]').getAttribute('data-key'),
        ).toBe('down')
        expect(await scans.getAttribute('aria-checked')).toBe('true')
        expect(await rowFill(scans)).toBe(background)
        await checkMintFocus(
          scans.locator('..').locator('.preview-choice-surface'),
        )
        expect(await textColor(scans.locator('.preview-choice-mark'))).toBe(
          selected,
        )
        await checkStartChoice(scans, 'Continue in browser')
        const actionStyle = () =>
          openBrowser.evaluate(element => {
            const style = getComputedStyle(element)
            return {
              background: style.backgroundColor,
              color: style.color,
              border: style.borderTopColor,
              width: style.borderTopWidth,
              ring: style.boxShadow,
            }
          })
        await openBrowser.hover()
        const hovered = await actionStyle()
        expect(hovered.color).toBe(mint)
        expect(hovered.border).toBe(hovered.color)
        await page.mouse.down()
        const pressed = await actionStyle()
        expect(pressed.color).not.toBe(hovered.color)
        expect(pressed.background).not.toBe(background)
        expect(pressed.width).toBe(hovered.width)
        expect(pressed.ring).toBe('none')
        await page.mouse.move(2, 2)
        await page.mouse.up()
        expect(await openBrowser.isVisible()).toBe(true)
        expect((await actionStyle()).ring).toBe('none')
        const legend = page.locator('.report-footer .keys > span')
        expect((await legend.allTextContents()).at(-1)).toBe('q/esc Quit')
        const [scanTab] = await Promise.all([
          page.waitForEvent('popup'),
          scans.press('Enter'),
        ])
        expect(await scans.getAttribute('aria-checked')).toBe('true')
        expect(await scans.isDisabled()).toBe(true)
        expect(await readOnly.isDisabled()).toBe(true)
        expect(await scanMarker.innerText()).toBe('✓')
        const confirmed = (await scans.boundingBox())!
        const muted = (await readOnly.boundingBox())!
        expect(confirmed.height).toBeGreaterThan(muted.height)
        expect(await textColor(scans)).toBe(selected)
        await readOnly.hover()
        const lockedRows = await choices.getByRole('radio').evaluateAll(rows =>
          rows.map(row => {
            const style = getComputedStyle(row)
            return [style.backgroundColor, style.borderTopColor]
          }),
        )
        const clear = 'rgba(0, 0, 0, 0)'
        expect(lockedRows).toEqual([
          ['rgb(32, 32, 35)', clear],
          [clear, clear],
        ])
        expect(await textColor(readOnly)).toBe('rgb(148, 148, 157)')
        const status = page.locator('#login-pending [role="status"]')
        expect(await status.getAttribute('tabindex')).toBeNull()
        const link = page.getByRole('link', { name: 'Reopen browser' })
        const reopenUrl = await link.getAttribute('href')
        if (!reopenUrl) {
          throw new Error('Missing sign-in link')
        }
        expect(await link.textContent()).toBe(reopenUrl)
        expect(new URL(reopenUrl).hash).toMatch(/^#scan=[a-f0-9]{12}$/)
        expect(scanTab.url()).toBe(reopenUrl)
        await scanTab.close()
        await page.keyboard.press('Tab')
        expect(
          await page
            .getByRole('button', { name: 'Cancel', exact: true })
            .evaluate(el => el === document.activeElement),
        ).toBe(true)
        const [reopenedTab] = await Promise.all([
          page.waitForEvent('popup'),
          link.click(),
        ])
        expect(reopenedTab.url()).toBe(reopenUrl)
        const badge = reopenedTab.getByRole('button', { name: 'Preview' })
        const ribbonStyle = () =>
          badge.evaluate(el => {
            const style = getComputedStyle(el)
            return {
              color: style.color,
              edge: style.borderTopColor,
              edgeImage: style.borderImageSource,
              fillImage: style.backgroundImage,
              fill: style.backgroundColor,
              glow: style.boxShadow,
              width: style.borderTopWidth,
              spansCorner:
                document.elementFromPoint(1, 71) === el &&
                document.elementFromPoint(71, 1) === el,
            }
          })
        const resting = await ribbonStyle()
        expect(resting.spansCorner).toBe(true)
        expect(resting.width).toBe('1px')
        expect(resting.edge).not.toBe(resting.fill)
        if (colorScheme === 'dark') {
          const shieldColors = await reopenedTab
            .locator('#socket-brand-gradient stop')
            .evaluateAll(stops =>
              stops.map(stop => getComputedStyle(stop).stopColor),
            )
          expect(shieldColors).toHaveLength(2)
          for (const color of shieldColors) {
            expect(resting.edgeImage).toContain(color)
          }
        } else {
          expect(resting.edgeImage).toContain('rgb(0, 143, 185)')
          expect(resting.edgeImage).toContain('rgb(22, 95, 234)')
        }
        expect(resting.fillImage).toContain('linear-gradient(90deg')
        expect(resting.glow).not.toBe('none')
        expect([mint, selected]).not.toContain(resting.fill)
        const theme = page.locator('#theme-toggle')
        await theme.hover()
        const { fill: hoverFill } = await buttonStyle(theme)
        await badge.hover()
        const hoverRibbon = await ribbonStyle()
        expect(hoverRibbon).toMatchObject({
          edge: hoverRibbon.color,
          edgeImage: 'none',
          fillImage: 'none',
          fill: hoverFill,
          width: resting.width,
        })
        if (colorScheme === 'dark') {
          expect(hoverRibbon.color).toBe(mint)
        } else {
          // The light surface needs a deeper shade of mint.
          expect(hoverRibbon.color).not.toBe(mint)
        }
        await reopenedTab.mouse.down()
        const pressedRibbon = await ribbonStyle()
        expect(pressedRibbon).toMatchObject({
          color: 'rgb(255, 255, 255)',
          width: resting.width,
          spansCorner: true,
        })
        expect(pressedRibbon.edgeImage).toBe(
          resting.fillImage.replace('90deg', '270deg'),
        )
        expect(pressedRibbon.fillImage).toContain('linear-gradient(270deg')
        expect(pressedRibbon.fillImage).not.toBe(pressedRibbon.edgeImage)
        expect(pressedRibbon.glow).toContain('inset')
        await reopenedTab.mouse.move(160, 120)
        await reopenedTab.mouse.up()
        expect(await ribbonStyle()).toEqual(resting)
        await badge.click()
        expect(await badge.isVisible()).toBe(false)
        const authorize = reopenedTab.getByRole('button', { name: 'Authorize' })
        expect(await authorize.isEnabled()).toBe(true)
        expect(await reopenedTab.getByRole('listitem').count()).toBe(8)
        expect(await reopenedTab.locator('.app-badge').isVisible()).toBe(false)
        expect(await reopenedTab.locator('aside svg').isVisible()).toBe(false)
        const organization = reopenedTab.getByLabel('For organization')
        expect(await organization.locator('option').allTextContents()).toEqual([
          'Acme Corp',
          'Acme Labs',
        ])
        await organization.selectOption({ label: 'Acme Labs' })
        const authTheme = reopenedTab.locator('#theme-toggle')
        const otherScheme = colorScheme === 'dark' ? 'light' : 'dark'
        const frameColor = () =>
          page
            .locator('#console .chrome')
            .evaluate(el => getComputedStyle(el).backgroundColor)
        const originalFrame = await frameColor()
        expect(
          await reopenedTab.locator('.preview-tools button:visible').count(),
        ).toBe(1)
        await authTheme.click()
        await page.locator(`html[data-theme="${otherScheme}"]`).waitFor()
        expect(await frameColor()).not.toBe(originalFrame)
        expect(await theme.getAttribute('aria-label')).toBe(
          `Switch to ${colorScheme} mode`,
        )
        await theme.click()
        await reopenedTab.locator(`html[data-theme="${colorScheme}"]`).waitFor()
        expect(await authTheme.getAttribute('aria-label')).toBe(
          `Switch to ${otherScheme} mode`,
        )
        expect(await frameColor()).toBe(originalFrame)
        expect(await organization.inputValue()).toBe('acme-labs')
        expect(await link.getAttribute('href')).toBe(reopenUrl)
        expect(await scans.isDisabled()).toBe(true)
        await finishApproval(authorize)
        await page.locator('#login-result-text').waitFor()
        expect(await scanMarker.innerText()).toBe('✓')
        const org = page.locator('#login-result-text .login-org')
        expect(await org.textContent()).toBe('acme-labs')
        expect(await textColor(org)).toBe(selected)
        expect(
          await page.locator('#login-result-hint code').allTextContents(),
        ).toEqual(['socket scan create', 'socket scan diff', 'socket ci'])

        const reset = page.getByRole('button', { name: 'Reset Mockup' })
        await reset.hover()
        expect(await buttonStyle(reset)).toMatchObject({
          color: mint,
          fill: 'rgb(36, 38, 41)',
        })
        await reset.click()
        expect(await readOnly.getAttribute('aria-checked')).toBe('true')
        expect(await marker.innerText()).toBe('❯')
        expect(await rowFill(readOnly)).toBe(background)
        const [readOnlyTab] = await Promise.all([
          page.waitForEvent('popup'),
          openBrowser.click(),
        ])
        expect(await readOnlyTab.getByRole('listitem').count()).toBe(3)
        expect(await readOnlyTab.locator('aside svg').isVisible()).toBe(true)
        expect(await readOnlyTab.getByText('Unverified app').isVisible()).toBe(
          true,
        )
        await finishApproval(
          readOnlyTab.getByRole('button', { name: 'Authorize' }),
        )
        await page.locator('#login-result-text').waitFor()
        expect(await page.locator('#login-result-text').textContent()).toBe(
          '✓ Signed in to acme-corp.',
        )
        expect(await textColor(org)).toBe(selected)
        expect((await readOnly.boundingBox())!.height).toBeGreaterThan(
          (await scans.boundingBox())!.height,
        )
        expect(await page.locator('#login-result-hint').textContent()).toBe(
          'Change privileges. Run socket login again.',
        )

        await page.getByRole('button', { name: 'Reset Mockup' }).click()
        const [cancelTab] = await Promise.all([
          page.waitForEvent('popup'),
          openBrowser.click(),
        ])
        await finishApproval(cancelTab.getByRole('button', { name: 'Cancel' }))
        await page.getByText('Sign-in canceled.').waitFor()

        await page.reload()
        const [shortcutTab] = await Promise.all([
          page.waitForEvent('popup'),
          page.keyboard.press('Enter'),
        ])
        expect(await legend.allTextContents()).toEqual(['q/esc Cancel'])
        await Promise.all([
          shortcutTab.waitForEvent('close'),
          page.keyboard.press(colorScheme === 'dark' ? 'Escape' : 'q'),
        ])
        await page.getByText('Sign-in canceled.').waitFor()
        expect(await legend.allTextContents()).toEqual(['q/esc Quit'])

        await page.getByRole('button', { name: 'Reset Mockup' }).click()
        await page.evaluate(() => {
          window.open = () => null
        })
        await openBrowser.click()
        await page.getByRole('button', { name: 'Authorize' }).click()
        await page.getByText('✓ Signed in to acme-corp.').waitFor()

        const pasted = await openPage({
          colorScheme,
          reducedMotion: 'reduce',
        })
        await pasted.goto(reopenUrl)
        await pasted.locator('#theme-toggle').click()
        await pasted.getByRole('button', { name: 'Authorize' }).click()
        await pasted.getByText('✓ Signed in to acme-corp.').waitFor()
        expect(new URL(pasted.url()).hash).toBe('')
        expect(await pasted.locator('html').getAttribute('data-theme')).toBe(
          otherScheme,
        )
        expect(await pasted.locator('#version-toggle').isVisible()).toBe(true)
        await pasted.close()
        if (isBuiltin('node:ffi')) {
          await page.reload()
          await compareLoginScreen(page, colorScheme)
        }
      } finally {
        await page.close()
      }
    }),
  )
}, 30_000)

const buttonStyle = (button: Locator) =>
  button.evaluate(el => {
    const style = getComputedStyle(el)
    return {
      border: style.borderTopWidth,
      shadow: style.boxShadow,
      fill: style.backgroundColor,
      color: style.color,
    }
  })

it('switches between npm and native without changing access or starting a second sign-in', async () => {
  const url = await servePreviews(new Map([['/', await loginPreview]]))
  const page = await openPage({
    viewport: { width: 420, height: 640 },
    reducedMotion: 'reduce',
    colorScheme: 'dark',
  })
  page.setDefaultTimeout(4000)
  await page.goto(url)
  const toggle = page.locator('#version-toggle')
  const theme = page.locator('#theme-toggle')
  const read = page.getByRole('radio', {
    name: 'Read alerts, packages, and threats',
  })
  const scans = page.getByRole('radio', { name: 'Upload and compare scans' })
  expect(await toggle.textContent()).toBe('ver2')
  const resting = await buttonStyle(theme)
  expect(resting).toMatchObject({ border: '0px', shadow: 'none' })
  expect(await buttonStyle(toggle)).toEqual(resting)
  expect(await toggle.locator('sup').innerText()).toBe('2')
  const box = (await toggle.boundingBox())!
  expect(box.width).toBe(box.height)
  expect((await theme.boundingBox())!.x).toBeGreaterThanOrEqual(
    box.x + box.width,
  )
  await read.press('ArrowDown')
  await theme.hover()
  const highlight = await buttonStyle(theme)
  await toggle.hover()
  expect(await buttonStyle(toggle)).toEqual(highlight)
  await page.mouse.down()
  expect((await buttonStyle(toggle)).fill).not.toBe(highlight.fill)
  await page.mouse.up()
  expect(await toggle.textContent()).toBe('ver1')
  const banner = page.locator('.npm-header')
  const lines = (await banner.innerText()).split('\n')
  expect(lines).toHaveLength(4)
  expect(lines[0]).toBe('   _____         _       _        /---------------')
  expect(lines[1]).toMatch(/\| CLI: v1\./)
  expect(lines[3]).toContain('Command: `socket login`, cwd: ~')
  expect(await page.locator('#view > .head').isVisible()).toBe(false)
  expect(await page.locator('#login-continue').isVisible()).toBe(false)
  expect(await scans.getAttribute('aria-checked')).toBe('true')
  expect(await read.locator('code').first().isVisible()).toBe(false)
  expect(await scans.locator('code').allTextContents()).toEqual([
    'socket scan create',
    'socket scan diff',
    'socket ci',
  ])
  await theme.click()
  await page.mouse.move(0, 0)
  expect(await buttonStyle(toggle)).toEqual(await buttonStyle(theme))
  expect(await toggle.textContent()).toBe('ver1')
  await page.reload()
  expect(await toggle.textContent()).toBe('ver1')
  await compareNpmLogin(page, 'read')
  await page.keyboard.press('ArrowDown')
  await compareNpmLogin(page, 'scan')
  const [tab] = await Promise.all([
    page.waitForEvent('popup'),
    page.keyboard.press('Enter'),
  ])
  expect(await page.locator('.npm-link-label').isVisible()).toBe(true)
  const link = page.locator('#login-url')
  const target = await link.getAttribute('href')
  expect(new URL(target!).hash).toMatch(/^#scan=/)
  await toggle.click()
  expect(await banner.isVisible()).toBe(false)
  expect(await page.locator('#view > .head').isVisible()).toBe(true)
  expect(await page.locator('#login-cancel').isVisible()).toBe(true)
  expect(await scans.isDisabled()).toBe(true)
  expect(await link.getAttribute('href')).toBe(target)
  await finishApproval(tab.getByRole('button', { name: 'Authorize' }))
  await page.getByText('✓ Signed in to acme-corp.').waitFor()
  await toggle.press('Space')
  expect(await toggle.textContent()).toBe('ver1')
  expect(await page.locator('#login-result-text').isVisible()).toBe(true)
  expect(await read.isVisible()).toBe(false)
  expect(await scans.isVisible()).toBe(true)
}, 15000)

it('can wait for an access choice before showing the browser action', async () => {
  const url = await servePreviews(new Map([['/', await loginPreview]]))
  const page = await openPage({ reducedMotion: 'reduce' })
  await page.goto(url + '#pick')
  const action = page.getByRole('button', { name: 'Continue in browser' })
  const choices = page.getByRole('radio')
  expect(await page.getByRole('radio', { checked: true }).count()).toBe(0)
  expect(await action.isVisible()).toBe(false)
  expect(await page.locator('.keys').innerText()).toContain('Select')
  await choices.first().press('Enter')
  expect(await page.locator('.keys').innerText()).toContain(
    'Continue in browser',
  )
  await checkStartChoice(choices.first(), 'Continue in browser')
  await choices.last().click()
  await checkStartChoice(choices.last(), 'Continue in browser')
  expect(page.context().pages()).toHaveLength(1)
  const [approval] = await Promise.all([
    page.waitForEvent('popup'),
    action.press('Enter'),
  ])
  expect(new URL(approval.url()).hash).toMatch(/^#scan=/u)
}, 15_000) // Allow time for Chrome to start and open the approval tab on CI.
