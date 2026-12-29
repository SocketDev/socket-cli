import { promises as fs } from 'node:fs'
import { isBuiltin } from 'node:module'
import { inflateSync } from 'node:zlib'

import { parseFragment } from 'parse5'
import sharp from 'sharp'
import { expect, it } from 'vitest'

import { buildStandaloneHelp } from '../../../../../scripts/refresh/header/help-preview.mts'
import {
  previewSections,
  sectionsForPreview,
} from '../../../../../scripts/refresh/header/preview-sections.mts'
import {
  additionalFirewallTools,
  unsupportedWrappers,
} from '../../../../../src/sea/firewall-tools.mts'
import { getHelpLogo } from '../../../../../src/utils/terminal/header/render.mts'
import { rootHelpCatalog } from '../../../../../src/utils/terminal/help/catalog.mts'
import { helpPalette } from '../../../../../src/utils/terminal/help/palette.mts'

const preview = buildStandaloneHelp()

it('requires a section list for each build and rejects conflicting claims', () => {
  expect(() => sectionsForPreview('socket unknown')).toThrow(
    'Declare the v1 and v2 sections',
  )
  for (const command of Object.keys(previewSections)) {
    const builds = sectionsForPreview(command)
    for (const version of ['v1', 'v2'] as const) {
      const { matched, previewOnly = [], proposed = [] } = builds[version]
      const sections = [...matched, ...proposed, ...previewOnly]
      expect(matched.length, command).toBeGreaterThan(0)
      expect(new Set(sections).size, command + ' ' + version).toBe(
        sections.length,
      )
    }
  }
  expect(sectionsForPreview('socket scan setup').v2.proposed).toContain(
    'JSON review pane',
  )
  expect(sectionsForPreview('socket login').v2.previewOnly).toContain(
    'simulated approval',
  )
})

it('describes each supported Firewall command in the preview', async () => {
  const html = await preview
  const tools = ['npm', 'npx', 'pnpm', 'yarn', ...additionalFirewallTools]
    .filter(name => !unsupportedWrappers.has(name))
    .sort()
  const commands = rootHelpCatalog['Socket Firewall']
  expect(Object.keys(commands)).toEqual(tools)
  for (const [name, description] of Object.entries(commands)) {
    expect(html).toContain(`socket ${name}<span>${description}</span>`)
    expect(description).not.toBe(`Run ${name} with checks.`)
  }
  expect(commands.go).toContain('Linux')
})

it('uses the terminal still image and frame boundaries in the Help preview', async () => {
  const html = await preview
  const logo = getHelpLogo()
  const canvas = /<canvas\b[^>]*\bdata-layout="[^"]+"[^>]*>/u.exec(html)?.[0]
  expect(canvas).toBeDefined()
  const [element] = parseFragment(canvas!).childNodes
  const layoutAttr =
    element && 'attrs' in element
      ? element.attrs.find(attr => attr.name === 'data-layout')
      : undefined
  expect(layoutAttr).toBeDefined()
  const layout = JSON.parse(layoutAttr!.value)
  expect(layout.frameEnds).toEqual(logo.frameEnds)
  expect(layout.loopFrame).toBe(logo.loopFrame)
  expect(layout.loopStartMs).toBe(logo.loopStartMs)
  expect(
    html.includes('--still:url(data:image/png;base64,' + logo.dots + ')'),
  ).toBe(true)
})

it.each(['light', 'dark'] as const)(
  'matches the %s Chromium row screenshot',
  async theme => {
    const { data, info } = await sharp(
      await fs.readFile(
        new URL(
          `../../../../../test/fixtures/help/${theme}.png`,
          import.meta.url,
        ),
      ),
    )
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    const logo = getHelpLogo()
    const palette = helpPalette[theme]
    const columns = info.width / 10
    const layers = [
      logo.commandFocus(0, 0, columns, undefined, palette.shortcut),
      logo.commandHover(0, 2, columns, palette.hover),
    ]
    const native = Buffer.alloc(data.length)
    for (const [index, output] of layers.entries()) {
      const payload = Array.from(
        // eslint-disable-next-line no-control-regex -- Kitty terminates each payload with ESC.
        output.matchAll(/m=[01];([A-Za-z0-9+/=]+)\x1b/gu),
        match => match[1],
      ).join('')
      const image = inflateSync(Buffer.from(payload, 'base64'))
      const background = Number.parseInt(
        (index ? palette.hover : '#18181b').slice(1) + 'ff',
        16,
      )
      for (let pixel = 0; pixel < info.width * 32; pixel++) {
        const rgba = image.readUInt32BE((info.width * 8 + pixel) * 4)
        native.writeUInt32BE(
          rgba || background,
          (index * 32 * info.width + pixel) * 4,
        )
      }
    }
    expect(native.equals(data)).toBe(true)
  },
)

// The OpenTUI renderer needs Node's native FFI support.
it.skipIf(!isBuiltin('node:ffi')).each(['dark', 'light'] as const)(
  'matches the %s preview when the terminal expands socket deps',
  async theme => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { mountHelp } = await import('../../../../../src/sea/help/panel.mts')
    const html = await preview
    const titles = Array.from(
      html.matchAll(/<details name="help-sections"[^>]*><summary>([^<]+)/gu),
      m => m[1],
    )
    const [, command, description, detailWidth, options] =
      /data-cmd="deps"><summary>([^<]+)<span>([^<]+)<\/span><\/summary><dl style="--detail-columns:(\d+)ch">(.*?)<\/dl>/u.exec(
        html,
      )!
    const width = Number(/--command-width: (\d+)ch/u.exec(html)![1])
    const stack = Number(
      /@container \(max-width: (\d+)ch\)\s*\{\s*\.commands/u.exec(html)![1],
    )
    const css =
      theme === 'dark'
        ? html
        : html.slice(html.indexOf(':root[data-theme="light"]'))
    const rgb = (property: string, source = css) => [
      ...Buffer.from(
        source.split('--console-' + property + ': #')[1]!.slice(0, 6),
        'hex',
      ),
      255,
    ]
    const test = await createTestRenderer({ width: 140, height: 55 })
    try {
      const panel = new BoxRenderable(test.renderer.root.ctx, {
        height: '100%',
      })
      test.renderer.root.add(panel)
      const sections = Object.entries(rootHelpCatalog).map(
        ([title, commands]) => ({ title, commands, lines: [] }),
      )
      mountHelp(test.renderer, panel, sections, () => {}, theme)
      await test.renderOnce()
      const lines = () =>
        test
          .captureCharFrame()
          .split('\n')
          .map(line => line.replaceAll('│', '').trim())
      expect(
        lines()
          .filter(line => /^[▼▶] (?!socket )/u.test(line))
          .map(line => line.slice(2)),
      ).toEqual(titles)
      const deprecated = test
        .captureSpans()
        .lines.flatMap(line => line.spans)
        .find(span => span.text.includes('▶ Deprecated'))!
      expect(deprecated.fg.toInts()).toEqual(rgb('label', html))
      test.mockInput.pressKey('ARROW_RIGHT')
      test.mockInput.pressKey('RETURN')
      await test.renderOnce()
      const scan = test.captureCharFrame().split('\n')
      const lastSubcommand = scan.findIndex(line => line.includes('view ·'))
      const firstScanFlag = scan.findIndex(line => line.includes('--header ·'))
      expect(lastSubcommand).toBeGreaterThanOrEqual(0)
      expect(firstScanFlag - lastSubcommand).toBe(3)
      const scanGuide = scan[lastSubcommand]!.indexOf('│')
      expect(scan[lastSubcommand + 1]![scanGuide]).toBe('│')
      expect(scan[lastSubcommand + 2]![scanGuide]).toBe('│')
      const lastScanFlag = scan.findIndex(line =>
        line.includes('--no-spinner ·'),
      )
      const nextCommand = scan.findIndex(line => line.includes('▶ socket ci'))
      expect(lastScanFlag).toBeGreaterThan(firstScanFlag)
      expect(nextCommand - lastScanFlag).toBe(4)
      expect(html).toContain('<div data-starts-flags><dt>--header')
      test.mockInput.pressKey('ARROW_LEFT')
      test.mockInput.pressKey('ARROW_LEFT')
      for (const key of [
        'ARROW_DOWN',
        'ARROW_DOWN',
        'ARROW_RIGHT',
        'ARROW_DOWN',
        'RETURN',
      ] as const) {
        test.mockInput.pressKey(key)
      }
      await test.renderOnce()
      const rows = lines()
      const selected = '▼ ' + command
      const index = rows.findIndex(row => row.startsWith(selected))
      expect(rows[index]).toBe('▼ ' + command!.padEnd(width) + description)
      const flags = Array.from(
        options!.matchAll(
          /<dt>([^<]+)<span class="detail-leader" aria-hidden="true">(·*)<\/span><\/dt><dd>([^<]+)<\/dd>/gu,
        ),
        m => [m[1], m[2], m[3]].filter(Boolean).join(' '),
      )
      expect(flags.length).toBeGreaterThan(0)
      const flagLine = () =>
        test
          .captureCharFrame()
          .split('\n')
          .find(line => line.includes('--json ·'))!
      const wide = flagLine()
      // The panel and guide take 11 cells, leaving the preview's 72.
      test.resize(83, 55)
      await test.renderOnce()
      const resized = flagLine()
      const firstFrame = test.captureCharFrame()
      await test.renderOnce()
      expect(test.captureCharFrame()).toBe(firstFrame)
      expect(wide.indexOf('Print JSON') - resized.indexOf('Print JSON')).toBe(
        57,
      )
      expect(wide.split('·').length - resized.split('·').length).toBe(57)
      expect(
        lines()
          .slice(index + 1)
          .filter(row => row.startsWith('--'))
          .slice(0, flags.length)
          .map(row => row.replace(/ +/gu, ' ')),
      ).toEqual(flags)
      const frame = test.captureCharFrame().split('\n')
      // The expanded command keeps its fill without a terminal box border.
      const openRow = frame.findIndex(line => line.includes(selected))
      expect(frame[openRow - 1]).not.toMatch(/[╭─╮]/u)
      expect(frame[openRow + 1]).not.toMatch(/[╰─╯]/u)
      const firstFlag = frame.findIndex(line => line.includes('--json ·'))
      const secondFlag = frame.findIndex(line => line.includes('--limit ·'))
      expect(secondFlag - firstFlag).toBe(2)
      const guide = frame[firstFlag]!.indexOf('│')
      expect(guide).toBeGreaterThanOrEqual(0)
      expect(frame[firstFlag]!.indexOf('Print JSON')).toBe(
        guide + 2 + Number(detailWidth),
      )
      expect(frame[firstFlag + 1]![guide]).toBe('│')
      expect(frame[secondFlag]![guide]).toBe('│')
      const span = test
        .captureSpans()
        .lines.flatMap(line => line.spans)
        .find(item => item.text === selected)!
      expect(span.fg.toInts()).toEqual(rgb('accent'))
      expect(span.bg.toInts()).toEqual(rgb('selection'))
      test.resize(stack, 55)
      await test.renderOnce()
      const narrow = lines()
      expect(narrow[narrow.indexOf(selected) + 1]).toBe(description)
      expect(narrow).toContain('--json')
      expect(narrow.join('')).not.toContain('·')
    } finally {
      await test.dispose()
    }
  },
)
