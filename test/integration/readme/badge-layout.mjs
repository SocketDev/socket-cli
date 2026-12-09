import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import * as marked from 'marked'
import playwright from 'playwright'

import * as coverageBadge from '../../../scripts/coverage-badge.mts'

test('project and social badges render in two rows before and after refresh', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'readme-layout-'))
  t.after(() => fs.rm(dir, { force: true, recursive: true }))
  const readmePath = path.join(dir, 'README.md')
  await fs.writeFile(readmePath, await fs.readFile('README.md'))
  const badgePath = path.join(dir, 'assets', 'coverage.svg')
  await fs.mkdir(path.dirname(badgePath), { recursive: true })
  await fs.copyFile('assets/coverage.svg', badgePath)
  const coveragePath = path.join(dir, 'coverage.json')
  await fs.writeFile(coveragePath, '{}')

  const browser = await playwright.chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 960, height: 300 } })
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/assets/coverage.svg') {
      await route.fulfill({
        contentType: 'image/svg+xml',
        body: await fs.readFile(badgePath),
      })
      return
    }
    const social = ['badge-follow-bluesky.svg', 'badge-follow-x.svg'].find(
      name => url.pathname === '/assets/' + name,
    )
    const body = social
      ? await fs.readFile(path.join('assets', social))
      : '<svg xmlns="http://www.w3.org/2000/svg" width="94" height="20"/>'
    await route.fulfill({ contentType: 'image/svg+xml', body })
  })

  async function verifyRows() {
    const header = (await fs.readFile(readmePath, 'utf8')).split(/^## /m)[0]
    await page.setContent(
      '<base href="https://readme.invalid/">' + marked.parse(header),
    )
    // GitHub strips comments after Markdown has established paragraph boundaries.
    await page.evaluate(() => {
      const walker = globalThis.document.createTreeWalker(
        globalThis.document.body,
        globalThis.NodeFilter.SHOW_COMMENT,
      )
      const comments = []
      while (walker.nextNode()) {
        comments.push(walker.currentNode)
      }
      for (const comment of comments) {
        comment.remove()
      }
    })
    const names = [
      'Socket Badge',
      'Coverage',
      'Follow @SocketSecurity',
      'Follow @socket.dev on Bluesky',
    ]
    const boxes = await Promise.all(
      names.map(async name => {
        const image = page.getByRole('img', { name, exact: true })
        await image.evaluate(element => element.decode())
        return image.boundingBox()
      }),
    )
    const [socket, coverage, x, bluesky] = boxes
    for (const [left, right] of [
      [socket, coverage],
      [x, bluesky],
    ]) {
      assert.ok(left.x + left.width <= right.x, 'badges appear in order')
      assert.ok(
        Math.max(left.y, right.y) <
          Math.min(left.y + left.height, right.y + right.height),
        'badges share a row',
      )
    }
    assert.ok(
      Math.max(socket.y + socket.height, coverage.y + coverage.height) <=
        Math.min(x.y, bluesky.y),
      'social badges are below project badges',
    )
  }

  try {
    await verifyRows()
    await coverageBadge.updateCoverageBadge({
      readmePath,
      unitCoveragePath: coveragePath,
      e2eCoveragePath: coveragePath,
    })
    await verifyRows()
  } catch (error) {
    await page.screenshot({ path: 'readme-badge-layout-failure.png' })
    throw error
  }
})
