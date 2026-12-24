import { afterAll, onTestFinished } from 'vitest'

import type { Browser, BrowserContextOptions } from 'playwright'

export async function launchPreviewBrowser() {
  // Non-macOS terminal suites don't use Playwright.
  const { chromium } = await import('playwright')
  return await chromium.launch({ channel: 'chrome' })
}

export type OpenPage = ReturnType<typeof createPreviewBrowser>

// Start Chrome once per suite. Give each page a clean context so tabs in
// one test can share storage without affecting the next test.
export function createPreviewBrowser() {
  let browser: Promise<Browser> | undefined
  afterAll(async () => {
    await (await browser)?.close()
    browser = undefined
  })
  return async (
    options: BrowserContextOptions = {},
    cleanup: typeof onTestFinished = onTestFinished,
  ) => {
    const session = await (browser ??= launchPreviewBrowser())
    const context = await session.newContext(options)
    cleanup(() => context.close())
    return await context.newPage()
  }
}
