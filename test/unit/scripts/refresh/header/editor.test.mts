import { once } from 'node:events'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it, vi } from 'vitest'

import { designPath } from '../../../../../scripts/refresh/header/artwork.mts'
import {
  boltProjectionDepths,
  boltProjectionTransform,
  projectBoltLight,
} from '../../../../../scripts/refresh/header/bolt-light.mts'
import { parseDesign } from '../../../../../scripts/refresh/header/design.mts'
import { renderGapGuide } from '../../../../../scripts/refresh/header/editor-brush.mjs'
import {
  decodeEditorFields,
  panelOpenPreference,
  particleMotionPhase,
  previewClock,
  previewPlayback,
  retimeParticleOffset,
  syncPanelAvailability,
} from '../../../../../scripts/refresh/header/editor-client.mjs'
import {
  colorToWheel,
  wheelToColor,
} from '../../../../../scripts/refresh/header/editor-color.mjs'
import {
  cancelWindowMs,
  countdownSeconds,
  createCountdown,
  decodeResetHistory,
  editorDesignKeys,
  readEditorState,
  readPreviewChoice,
  resetEditorDesign,
  writeEditorState,
} from '../../../../../scripts/refresh/header/editor-state.mts'
import {
  guidePixels,
  showPixelValue,
  showSliderValue,
} from '../../../../../scripts/refresh/header/editor-values.mjs'
import { buildLogoEditor } from '../../../../../scripts/refresh/header/editor.mts'
import { parseCommandHelp } from '../../../../../scripts/refresh/header/help-commands.mts'
import {
  buildStandaloneHelp,
  previewHeader,
  renderSections,
} from '../../../../../scripts/refresh/header/help-preview.mts'
import {
  previewAnimationAssets,
  previewSheets,
} from '../../../../../scripts/refresh/header/preview-sheet.mts'
import { createEditorServer } from '../../../../../scripts/refresh/header/serve-editor.mts'
import {
  mapGleamPhase,
  retimeGleamPhase,
} from '../../../../../scripts/refresh/header/timing.mts'
import { gleamCycle } from '../../../../../src/utils/terminal/header/art.mts'
import { helpPalette } from '../../../../../src/utils/terminal/help/palette.mts'

it('links only matching artwork and preserves text around it', async () => {
  const sheets = await previewSheets()
  const inline = await previewAnimationAssets()
  const page = '▶ ' + inline + ' ✓'
  const linked = sheets.link(Buffer.from(page))
  expect(linked).toBe(sheets.link(page))
  expect(linked).toMatch(/^▶ .*data-compact=.* ✓$/u)
  const stale = page.replace('data-inline', 'data-inline old')
  expect(sheets.link(Buffer.from(stale)) === stale).toBe(true)
})

it('refreshes both encodings after edits and file replacements', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'socket-preview-'))
  const file = join(dir, 'help.html')
  const server = createEditorServer(join(dir, 'editor.html'), file, [])
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Missing preview port')
    }
    const url =
      'http://127.0.0.1:' + address.port + '/preview/command/help.html'
    const read = async (encoding: string) => {
      const response = await fetch(url, {
        headers: { 'Accept-Encoding': encoding },
      })
      expect(response.headers.get('content-encoding')).toBe(
        encoding === 'gzip' ? 'gzip' : null,
      )
      expect(response.headers.get('cache-control')).toBe('no-store')
      return await response.text()
    }
    await writeFile(file, '<body>first')
    const initial = await read('gzip')
    expect(initial).toContain('Preview menu')
    expect(initial).toContain('first')
    expect(await read('identity')).toBe(initial)
    expect(await read('gzip')).toBe(initial)
    await writeFile(file, '<body>changed')
    expect(await read('gzip')).toContain('changed')
    const next = join(dir, 'new.html')
    await writeFile(next, '<body>updated')
    await rename(next, file)
    expect(await read('identity')).toContain('updated')
    expect(await read('gzip')).toContain('updated')
    await rm(file)
    expect((await fetch(url)).ok).toBe(false)
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('decodes little-endian distance fields without losing the high byte', () => {
  const field = {
    data: Buffer.from([0, 0, 1, 0, 0, 1, 255, 255]).toString('base64'),
  }
  const decoded = decodeEditorFields({
    shield: field,
    bolt: field,
    word: field,
  })
  expect(decoded.shield.data).toEqual(new Uint16Array([0, 1, 256, 65535]))
})

it('restores stored toggles including false values that override preview defaults', () => {
  const values = new Map<string, string>()
  const storage = () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  })
  const settings = {
    original: false,
    gleam: true,
    outline: true,
    'particles-shield': false,
    'particles-word': true,
    brushMode: 'erase',
    brushSize: 3.5,
    fillSize: 64,
  }
  writeEditorState('preferences', settings, storage)
  const restored = readEditorState('preferences', storage)
  expect(restored).toEqual(settings)
  expect(readPreviewChoice(restored ?? {}, 'original', true)).toBe(false)
  expect(readPreviewChoice(restored ?? {}, 'gleam')).toBe(true)
  expect(readPreviewChoice(restored ?? {}, 'particles-shield', true)).toBe(
    false,
  )
  expect(readPreviewChoice(restored ?? {}, 'missing', true)).toBe(true)
  values.set('preferences', 'invalid JSON')
  expect(readEditorState('preferences', storage)).toBeUndefined()
})

function createTestStorage(entries: Array<[string, string]>) {
  const values = new Map(entries)
  return {
    getItem: (key: string) => values.get(key),
    removeItem: (key: string) => values.delete(key),
    setItem: (key: string, value: string) => values.set(key, value),
  }
}

it('clears the draft and design overrides without losing preview choices', () => {
  const local = createTestStorage([
    [editorDesignKeys.draft, 'edited text and layout'],
    [editorDesignKeys.brushClear, 'undo'],
    [editorDesignKeys.fillSize, '64'],
    [editorDesignKeys.brushHistory, 'brush marks'],
    [editorDesignKeys.resetHistory, 'undo'],
    [editorDesignKeys.savedPath, 'old design.json'],
    ['theme', 'light'],
  ])
  const session = createTestStorage([
    [editorDesignKeys.particles, 'on'],
    [editorDesignKeys.particles + '.word', 'off'],
  ])
  const preferences = {
    'text-fallback': true,
    'panel-guides': false,
    'gleam-speed': 75,
    'guide-shield': true,
    brushMode: 'paint',
    brushSize: 1.5,
    fillSize: 68,
    brushPart: 'shield',
    'show-gaps-word': true,
    pausedFrame: { gleam: 230 },
    'original-shield': true,
    'particles-word': false,
  }

  resetEditorDesign(
    preferences,
    () => local,
    () => session,
  )

  expect(preferences).toEqual({ 'text-fallback': true, 'panel-guides': false })
  expect(local.getItem(editorDesignKeys.preferences)).toBe(
    JSON.stringify(preferences),
  )
  expect(local.getItem(editorDesignKeys.draft)).toBeUndefined()
  expect(local.getItem(editorDesignKeys.fillSize)).toBeUndefined()
  expect(local.getItem(editorDesignKeys.brushClear)).toBeUndefined()
  expect(local.getItem(editorDesignKeys.brushHistory)).toBeUndefined()
  expect(local.getItem(editorDesignKeys.resetHistory)).toBeUndefined()
  expect(local.getItem(editorDesignKeys.savedPath)).toBeUndefined()
  expect(session.getItem(editorDesignKeys.particles)).toBeUndefined()
  expect(session.getItem(editorDesignKeys.particles + '.word')).toBeUndefined()
  expect(local.getItem('theme')).toBe('light')
})

it('restores reset history through the same design validation as a saved design', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  design.word.taper = 79
  design.particles.shield.gravity = 0.82
  const history = { shield: [{ brush: design.shield.brush }] }
  const now = 4_000
  const expiresAt = now + cancelWindowMs
  const snapshot = { design, expiresAt, history }
  expect(decodeResetHistory(snapshot, now + 3_000)).toEqual(snapshot)
  expect(decodeResetHistory(snapshot, expiresAt)).toBeUndefined()
  expect(
    decodeResetHistory({ design: { layout: 'unknown' }, expiresAt }, now),
  ).toBeUndefined()
})

it('shows a ten-second cancellation countdown and expires at the deadline', () => {
  const deadline = 35_000
  expect(countdownSeconds(deadline, 25_000)).toBe(10)
  expect(countdownSeconds(deadline, 26_001)).toBe(9)
  expect(countdownSeconds(deadline, 34_999)).toBe(1)
  expect(countdownSeconds(deadline, 35_000)).toBe(0)
})

it('expires independent Shield and Letters resets on their own deadlines', () => {
  vi.useFakeTimers()
  try {
    const now = Date.now()
    const actions = new Map([
      ['shield', { expiresAt: now + 250 }],
      ['word', { expiresAt: now + 1600 }],
    ])
    const persist = vi.fn()
    const refresh = vi.fn()
    const tick = createCountdown(actions, persist, refresh)
    tick()
    tick()
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(250)
    expect([...actions.keys()]).toEqual(['word'])
    vi.advanceTimersByTime(1350)
    expect(actions.size).toBe(0)
    expect(persist).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('holds the last rendered frame and resumes without skipping elapsed time', () => {
  const clock = previewClock()
  expect(clock.frame(32)).toBe(32)
  clock.toggle(39)
  expect(clock.paused).toBe(true)
  expect(clock.frame(890)).toBe(32)
  clock.toggle(1000)
  expect(clock.paused).toBe(false)
  expect(clock.frame(1016)).toBe(48)
  clock.toggle(1020)
  clock.toggle(2080)
  expect(clock.frame(2096)).toBe(64)
})

it('stops playback for Gap Fill without losing a manual pause', () => {
  for (const manualPause of [false, true]) {
    expect(previewPlayback(manualPause, true)).toMatchObject({
      paused: true,
      label: 'Paused for Gap Fill',
    })
    expect(previewPlayback(manualPause, false)).toMatchObject({
      paused: manualPause,
      label: manualPause ? 'Play' : 'Pause',
    })
  }
})

it('locks motion during Gap Fill without saving the temporary collapse', () => {
  for (const open of [true, false]) {
    const attributes = new Map<string, string>()
    const summary = {
      setAttribute: attributes.set.bind(attributes),
      removeAttribute: attributes.delete.bind(attributes),
    }
    const section = { open, dataset: {}, firstElementChild: summary }
    // Refreshing the controls while paused must keep the original preference.
    syncPanelAvailability(section, false, true)
    syncPanelAvailability(section, false, true)
    expect(section.open).toBe(false)
    expect(panelOpenPreference(section)).toBe(open)
    expect(attributes.get('aria-disabled')).toBe('true')
    syncPanelAvailability(section, false)
    expect(section.open).toBe(open)
    expect(attributes.get('aria-disabled')).toBe('false')
    syncPanelAvailability(section, true, true)
    expect(section.open).toBe(false)
    expect(section.dataset).not.toHaveProperty('paused')
    expect(panelOpenPreference(section)).toBe(open)
    syncPanelAvailability(section, false)
    expect(section.open).toBe(open)
  }
})

it('converts brush diameters and stroke widths to guide pixels', () => {
  expect(guidePixels(2 * 2.25)).toBe('7.16')
  expect(guidePixels(2 * 2.25, 1.1)).toBe('7.88')
  expect(guidePixels(0.32)).toBe('0.51')
})

it('keeps units tight on screen and reads pixels aloud', () => {
  const attrs = new Map<string, string>()
  const input = { value: '90', setAttribute: attrs.set.bind(attrs) }
  const output = { value: '' }
  const pixels = { firstElementChild: { textContent: '' } }
  showPixelValue(input, pixels, guidePixels(4.5))
  expect(pixels.firstElementChild.textContent).toBe('7.16')
  expect(attrs.get('aria-valuetext')).toBe('7.16 pixels')
  showSliderValue(input, output)
  expect(output.value).toBe('90%')
  expect(attrs.get('aria-valuetext')).toBe('90%')
})

it('round-trips custom outline colors through the wheel', () => {
  for (const hex of [
    '#000000',
    '#808080',
    '#ffffff',
    '#ff0000',
    '#00ff00',
    '#0000ff',
    '#8c50ff',
    '#92dbd2',
  ]) {
    expect(wheelToColor(colorToWheel(hex))).toBe(hex)
  }
})

it('marks painted gaps and leaves only unoccupied sites open', () => {
  const sites = [3, 4, 5].map(x => ({ x, y: 9, radius: 0.3 }))
  const filled = [sites[0]!]
  const placed = [{ x: 4.04, y: 9, radius: 0.23 }]
  const markup = renderGapGuide(
    { gaps: sites, radius: 0.3 },
    0,
    100,
    filled,
    placed,
  )
  expect(markup).toContain('gap-open" data-count="1"')
  expect(markup).toContain('gap-filled" data-count="2"')
})

it('previews the requested fill diameter only where the brush can paint it', () => {
  const grid = {
    radius: 1,
    gaps: [
      { x: 1, y: 4, radius: 0.5 },
      { x: 3, y: 4, radius: 0.25 },
    ],
  }
  const preview = (size: number) => renderGapGuide(grid, 0, size, [], [])
  expect(preview(50)).toContain(
    'gap-open" data-count="1" d="M0.500 4.000a0.500',
  )
  expect(preview(50)).toContain('gap-small" data-count="1"')
  expect(preview(25)).toContain(
    'gap-open" data-count="2" d="M0.750 4.000a0.250',
  )
  expect(preview(100)).toContain('gap-small" data-count="2"')
  expect(preview(0)).toContain('gap-open" data-count="0"')
})

it('projects the whole bolt horizontally while the light crosses it', () => {
  const aperture = { x: 4, y: 10, width: 8, height: 14 }
  const left = projectBoltLight(aperture, 4)!
  const center = projectBoltLight(aperture, 8)!
  const right = projectBoltLight(aperture, 12)!
  expect(projectBoltLight(aperture, 0)).toBeUndefined()
  expect(projectBoltLight(aperture, 16)).toBeUndefined()
  expect(left.travel).toBeLessThan(0)
  expect(center.travel).toBeCloseTo(0)
  expect(right.travel).toBeGreaterThan(0)
  expect(center.opacity).toBeGreaterThan(left.opacity)
  expect(center.opacity).toBeGreaterThan(right.opacity)
  expect([left, center, right].map(light => light.centerY)).toEqual([
    17, 17, 17,
  ])
  expect(boltProjectionDepths.at(-1)).toBe(1)
  expect(boltProjectionTransform(center, 0)).toBe(
    'translate(0.000 0.000) scale(1.000)',
  )
  expect(boltProjectionTransform(left, 1)).not.toBe(
    boltProjectionTransform(right, 1),
  )
})

it('validates saved outline colors and alignment', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  expect(
    parseDesign(JSON.stringify({ ...design, wordOutlineColor: '#A080FF' }))
      .wordOutlineColor,
  ).toBe('#a080ff')
  expect(() =>
    parseDesign(JSON.stringify({ ...design, shieldOutlineColor: 'purple' })),
  ).toThrow('Invalid shield outline color')
  expect(
    parseDesign(JSON.stringify({ ...design, wordOutlineAlignment: 'outward' }))
      .wordOutlineAlignment,
  ).toBe('outward')
  expect(
    parseDesign(JSON.stringify({ ...design, shieldOutlineAlignment: 'center' }))
      .shieldOutlineAlignment,
  ).toBeUndefined()
  expect(() =>
    parseDesign(JSON.stringify({ ...design, wordOutlineAlignment: 'inside' })),
  ).toThrow('Invalid word outline alignment')
})

it('changes each part’s gleam speed without moving the handoff or changing the pause', () => {
  const base = { handoff: 250, duration: 1000 }
  const adjusted = { handoff: 500, duration: 1100 }
  expect(mapGleamPhase(125, base, adjusted)).toBe(250)
  expect(mapGleamPhase(250, base, adjusted)).toBe(500)
  expect(mapGleamPhase(625, base, adjusted)).toBe(800)
  expect(mapGleamPhase(800, adjusted, base)).toBe(625)
  expect(mapGleamPhase(1400, base, adjusted)).toBe(1500)
  expect(gleamCycle(adjusted.duration, { shield: 0, word: 0 }).cycleMs).toBe(
    4100,
  )
})

it('keeps a resting gleam in the pause when a speed change shortens it', () => {
  const before = { sweep: { handoff: 500, duration: 2600 }, cycleMs: 5600 }
  const after = { sweep: { handoff: 500, duration: 2400 }, cycleMs: 5000 }
  expect(retimeGleamPhase(2600, before, after)).toBe(2400)
  expect(retimeGleamPhase(5450, before, after)).toBe(4870)
  expect(retimeGleamPhase(4870, after, before)).toBe(5450)
  expect(retimeGleamPhase(1550, before, after)).toBe(1450)
})

it('reuses a nearby common loop and preserves independent clocks', () => {
  expect(gleamCycle(2255, { shield: 5000, word: 0 })).toEqual({
    cycleMs: 5000,
    replayLights: true,
  })
  expect(gleamCycle(2255, { shield: 5000, word: 5000 }).cycleMs).toBe(5000)
  expect(gleamCycle(2255, { shield: 5000, word: 4000 }).cycleMs).toBe(5255)
  expect(gleamCycle(2255, { shield: 8000, word: 0 }).cycleMs).toBe(5255)
  const periods = { shield: 0, word: 5000 }
  expect(gleamCycle(1500, periods).replayLights).toBe(true)
  expect(gleamCycle(1499, periods).replayLights).toBe(false)
  expect(gleamCycle(2500, periods).replayLights).toBe(true)
  expect(gleamCycle(2501, periods).replayLights).toBe(false)
  expect(gleamCycle(0, { shield: 3000, word: 0 }).replayLights).toBe(false)
})

it('retimes particle speed without jumping to a different position', () => {
  const elapsed = 650
  const faster = retimeParticleOffset(elapsed, 1, 2, 0)
  expect(particleMotionPhase(elapsed, 2, faster)).toBe(
    particleMotionPhase(elapsed, 1, 0),
  )
  expect(particleMotionPhase(elapsed + 50, 2, faster)).toBe(
    particleMotionPhase(elapsed + 100, 1, 0),
  )
  expect(particleMotionPhase(0, 1, -500)).toBe(0.875)
})

it('preserves separate particle speeds and defaults older designs to the original rate', async () => {
  const design = parseDesign(await readFile(designPath, 'utf8'))
  delete design.particles.shield.speed
  expect(
    parseDesign(JSON.stringify(design)).particles.shield.speed,
  ).toBeUndefined()
  design.particles.shield.speed = 0.5
  design.particles.word.speed = 1.75
  expect(parseDesign(JSON.stringify(design)).particles).toEqual(
    design.particles,
  )
  design.particles.word.speed = 0.1
  expect(() => parseDesign(JSON.stringify(design))).toThrow(
    'Invalid particle speed',
  )
})

it('extracts command rows and wrapped flags without including examples', () => {
  expect(
    parseCommandHelp(`
Commands:
  list      List all packages

Options:
  -o, --output <file>  Write a report
                       to the chosen file
  --json               Use JSON

Examples:
  socket test --json
`),
  ).toEqual({
    list: 'List all packages',
    '-o, --output <file>': 'Write a report to the chosen file',
    '--json': 'Use JSON',
  })
  expect(parseCommandHelp('  Usage\n    $ socket logout\n')).toEqual({
    Usage: 'socket logout',
  })
  expect(() => parseCommandHelp('')).toThrow('No commands')
})

it('renders closed command details inside the help accordion', async () => {
  const sections = await renderSections()
  const deps = sections.match(
    /<details name="help-commands" data-cmd="deps">(.*?)<\/details>/u,
  )?.[1]
  expect(deps).toContain('<summary>socket deps')
  expect(
    Array.from((deps ?? '').matchAll(/<dt>([^<]+)/gu), match => match[1]),
  ).toEqual(['--json', '--limit', '--markdown', '--offset', '--purls'])
  expect(sections).toContain('--output &lt;file&gt;')
  expect(sections.match(/<details [^>]* open>/gu)).toEqual([
    '<details name="help-sections" open>',
  ])
})

it('aligns CI flags and keeps exceptionally long fix flags from widening the column', async () => {
  const sections = await renderSections()
  const ci = sections.match(/data-cmd="ci">(.*?)<\/details>/u)?.[1]
  expect(ci).toContain('--detail-columns:27ch')
  expect(ci).not.toContain('detail-stacked')
  expect(ci).toContain(
    '--exit-code-on-api-error<span class="detail-leader" aria-hidden="true">·</span>',
  )
  expect(sections).toContain(
    '<div class="detail-stacked"><dt>--dynamic-sbom-inference-continue-on-resolution-errors',
  )
})

it('builds the standalone page with importable editor and brush mounts', async () => {
  const [html, help, header] = await Promise.all([
    buildLogoEditor(),
    buildStandaloneHelp(),
    previewHeader(),
  ])
  expect(html).toContain('<title>Designer › Header</title>')
  expect(help).toContain('<title>Socket Help</title>')
  const last = help.split('<details name="help-sections"').at(-1)
  expect(last).toMatch(/^ data-deprecated><summary>Deprecated<\/summary>/u)
  expect(last).toContain('data-cmd="optimize"')
  expect(help.match(/data-cmd="optimize"/gu)).toHaveLength(1)
  expect(help).not.toContain('Optimize deps')
  const deprecated = help.split('\n\n  Deprecated\n')[1]?.split('</pre>')[0]
  expect(deprecated).toMatch(/socket optimize\s+Set package overrides\./u)
  expect(header).toContain('aria-label="Copy socket --help"')
  expect(header).toContain(
    '<span class="unset">·</span> <span class="unset">no org</span> <span class="unset">·</span> token <span class="bad">disabled</span>',
  )
  for (const page of [html, help]) {
    expect(page.includes(header)).toBe(true)
    expect(page.match(/id="theme-toggle"/g)).toHaveLength(1)
    expect(page.indexOf('socket-cli.preview.theme.v1')).toBeGreaterThan(0)
    expect(page.indexOf('socket-cli.preview.theme.v1')).toBeLessThan(
      page.indexOf('<style>'),
    )
    expect(page).not.toMatch(
      /THEME_INIT|THEME_BUTTON|HELP_(DARK|LIGHT)_PALETTE/,
    )
    for (const colors of Object.values(helpPalette)) {
      expect(page).toContain(`--console-shortcut: ${colors.shortcut};`)
      expect(page).toContain(`--console-hover: ${colors.hover};`)
      expect(page).toContain(`--console-selection: ${colors.fill};`)
    }
    for (const size of ['16x16', '32x32']) {
      expect(page).toContain(
        `<link rel="icon" type="image/png" sizes="${size}" href="data:image/png;base64,iVBOR`,
      )
    }
    expect(page).toContain('· cwd:')
    expect(page).not.toContain('SOCKET_CLI_NO_API_TOKEN')
  }
  expect(html).toContain('mountHeaderEditor({ saved:')
  expect(html).toContain('function mountBrushControls(')
  expect(html).toContain('function mountHeaderEditor(')
  expect(html).not.toMatch(
    /EDITOR_CLIENT|EDITOR_FIELDS|BRUSH_BEHAVIOR|PREVIEW_OPEN|PREVIEW_CLOSE/,
  )
  expect(html).toContain('data-panel="console-demo" open')
  expect(html).toContain('data-panel="guides" open')
  expect(html).toContain('data-panel="layout-columns">')
  expect(html).toContain('<select id="columns" aria-label="Columns">')
  expect(html).toContain('data-brush="show-gaps"')
  expect(html.match(/<use href="#gap-cross"/gu)).toHaveLength(2)
  expect(html.match(/<use href="#motion-lock"/gu)).toHaveLength(2)
  expect(html).toContain('Reset Shield')
  expect(html).toContain('Reset Letters')
  expect(html).toContain('<symbol id="pixel-unit"')
  expect(html).not.toContain('ᵖˣ')
  expect(html.replaceAll('\\"', '"')).toContain('<use href="#pixel-unit"/>')
  for (const part of ['shield', 'word']) {
    expect(html).toContain(`id="${part}-outline-color-default"`)
    expect(html).toContain(`id="${part}-outline-color-sample"`)
    expect(html).toContain(`id="${part}-outline-toggle"`)
    expect(html).toContain(`id="${part}-outline-width"`)
    const group = `${part}-outline-alignment`
    expect(html).toContain(`<fieldset class="outline-alignment" id="${group}"`)
    for (const label of ['Outward', 'Center', 'Inward']) {
      expect(html).toContain(
        `type="radio" name="${group}" value="${label.toLowerCase()}" aria-label="${label}"`,
      )
    }
    expect(html).toContain(`popovertarget="${part}-outline-color-picker"`)
  }
  expect(html.match(/>Default<\/button>/gu)).toHaveLength(2)
  expect(html.match(/class="color-wheel"/gu)).toHaveLength(2)
  expect(html).toContain('id="bolt-light-sheet"')
  expect(html).not.toMatch(
    /LOGO_GRADIENTS|LOGO_OUTLINES|BOLT_LIGHT_DEFINITIONS/,
  )
  expect(html).not.toContain('name="header-width"')
  const options =
    '<option value="solid">Solid</option><option value="dotted">Dotted</option><option value="rim">Dotted rim</option>'
  expect(html.match(new RegExp(options, 'g'))).toHaveLength(2)
})
