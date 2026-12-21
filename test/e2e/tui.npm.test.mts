import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { createTerminal } from '@termless/core'
import { createXtermBackend } from '@termless/xtermjs'
import { expect, it, onTestFinished } from 'vitest'

import pkg from '../../package.json' with { type: 'json' }
import { describeTuiSnapshots } from '../lib/termless/tui-snapshots.mts'

describeTuiSnapshots(
  'npm',
  [process.execPath, path.resolve('bin/cli.js')],
  async rows => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'socket-npm-tui-'))
    const terminal = createTerminal({
      backend: createXtermBackend(),
      cols: 120,
      rows,
    })
    onTestFinished(async () => {
      await terminal.close()
      await rm(cwd, { recursive: true, force: true })
    })
    return { cwd, terminal }
  },
)

// Match the native preview checks on the macOS runner with Chrome.
it.skipIf(process.platform !== 'darwin')(
  'matches v1 help and images to the built npm CLI',
  async () => {
    const { chromium } = await import('playwright')
    const { buildStandaloneHelp } = await import(
      '../../scripts/refresh/header/help-preview.mts'
    )
    const { buildImagePreview } = await import(
      '../../scripts/refresh/header/image-preview.mts'
    )
    const { servePreviews } = await import(
      '../../scripts/test/preview-server.mts'
    )
    const cwd = await realpath(
      await mkdtemp(path.join(tmpdir(), 'socket-npm-preview-')),
    )
    onTestFinished(() => rm(cwd, { recursive: true, force: true }))
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    )
    await writeFile(path.join(cwd, 'a.svg'), svg)
    const images = await buildImagePreview(
      [
        {
          file: 'logos/a.svg',
          before: svg.length,
          after: svg.length,
          status: 'unchanged',
          message: 'No smaller verified file.',
        },
      ],
      async () => svg,
    )
    const origin = await servePreviews(
      new Map([
        ['/help', await buildStandaloneHelp()],
        ['/images', images],
      ]),
    )
    const browser = await chromium.launch({ channel: 'chrome' })
    onTestFinished(() => browser.close())
    const page = await browser.newPage()
    async function compare(route: string, ...args: string[]) {
      const { stderr, stdout } = await promisify(execFile)(
        process.execPath,
        [path.resolve('bin/cli.js'), ...args],
        {
          cwd,
          env: {
            HOME: cwd,
            PATH: process.env.PATH,
            NO_COLOR: '1',
            NO_UPDATE_NOTIFIER: '1',
            SOCKET_CLI_NO_API_TOKEN: '1',
          },
          timeout: 10_000,
        },
      )
      await page.goto(origin + route)
      const toggle = page.locator('#version-toggle')
      if (route === '/help') {
        await toggle.click()
      }
      expect(await toggle.innerText()).toBe('ver1')
      const header = page.locator('.npm-header')
      const output = page.locator('.npm-output')
      expect(await header.isVisible()).toBe(true)
      expect(await output.isVisible()).toBe(true)
      // The local build and the preview use different versions and directories.
      expect(await header.innerText()).toBe(
        stderr
          .trimEnd()
          .replace(cwd, '~')
          .replace(/CLI: v[^\n]+/u, 'CLI: v' + pkg.socket.publish.npm.version),
      )
      // The preview uses a margin for the blank line below the header.
      expect(await output.innerText()).toBe(
        stdout.replace(/^\n/u, '').trimEnd(),
      )
    }
    await compare('/help', '--help')
    await compare('/images', 'optimize', '--images')
  },
  30_000,
)
