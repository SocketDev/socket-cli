import { expect } from 'vitest'

import { checkStartChoice } from './preview-choices.mts'
import { compareLegend } from './preview-pixels.mts'
import { buildLoginPreview } from '../../../scripts/refresh/header/login-preview.mts'
import { buildScanSetupPreview } from '../../../scripts/refresh/header/scan-setup-preview.mts'
import { servePreviews } from '../../../scripts/test/preview-server.mts'

import type { OpenPage } from './preview-browser.mts'
import type { TestTerminal } from '@termless/core'

let setup: Promise<string> | undefined

export async function openPromptPreview(
  variant: 'npm' | 'sea',
  flow: 'login' | 'setup',
  terminal: TestTerminal,
  openPage: OpenPage,
) {
  const html = await (flow === 'login'
    ? buildLoginPreview()
    : (setup ??= buildScanSetupPreview()))
  const origin = await servePreviews(new Map([['/', html]]))
  const page = await openPage({
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    viewport: { width: 1280, height: 820 },
  })
  page.setDefaultTimeout(5000)
  await page.goto(origin)
  if (variant === 'npm') {
    await page.locator('#version-toggle').click()
  }
  const selected = page.getByRole('radio', { checked: true })
  await selected.focus()
  async function compareChoice() {
    const question = await page.locator('.preview-question:visible').innerText()
    expect(terminal.screen.getText()).toContain(
      question.split(' (Use arrow keys)')[0],
    )
    const label = await selected.locator('.preview-choice-label').innerText()
    const mark = terminal.findText('❯ ' + label)
    expect(mark, label).toBeTruthy()
    for (const option of await page
      .locator('.preview-choice-label:visible')
      .allInnerTexts()) {
      expect(terminal.screen.getText()).toContain(option)
    }
    if (variant === 'sea' || flow === 'login') {
      expect(terminal.screen.getText()).toContain(
        await selected.locator('.preview-choice-detail').innerText(),
      )
    }
    if (variant === 'sea') {
      const action = await page
        .locator('.preview-inline-action:visible')
        .innerText()
      await checkStartChoice(selected, action)
      // A key press briefly changes the legend ink. Compare it at rest.
      await page.locator('.keys [data-pressed]').waitFor({ state: 'hidden' })
      await terminal.waitForStable(100)
      await compareLegend(page, terminal)
      const button = terminal.findText(action)!
      expect(button.row - mark!.row).toBe(4)
      // The terminal can only center a button to the nearest cell.
      expect(
        Math.abs(
          mark!.col + 2 + label.length / 2 - button.col - action.length / 2,
        ),
      ).toBeLessThanOrEqual(1)
    }
  }
  return { page, compareChoice }
}
