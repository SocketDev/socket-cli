import { isBuiltin } from 'node:module'

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  leftClick,
  testFrames,
} from '../../../../scripts/test/termless/renderer.mts'
import { screenTitles } from '../../../../src/utils/terminal/screen-titles.mts'
import { checkCopyFeedback } from '../../../lib/termless/copy-feedback.mts'

import type { TestRendererSetup } from '@opentui/core/testing'

const { createCliRenderer } = vi.hoisted(() => ({
  createCliRenderer: vi.fn<() => Promise<TestRendererSetup['renderer']>>(),
}))

vi.mock('@opentui/core', async original => ({
  ...(await original<typeof import('@opentui/core')>()),
  createCliRenderer,
  setRenderLibPath: vi.fn(),
}))

const save = async (file: string) => file
const criticalChart = (frame: string) => frame.split('Main branch', 1)[0]!

function position(content: string, label: string): [number, number] {
  const lines = content.split('\n')
  const y = lines.findIndex(line => line.includes(label))
  expect(y).toBeGreaterThanOrEqual(0)
  return [lines[y]!.indexOf(label) + 1, y]
}

describe.skipIf(!isBuiltin('node:ffi'))('OpenTUI screens', () => {
  let displayCommand = 'socket fixture'
  let ui: typeof import('../../../../src/sea/opentui.mts')
  let createTestRenderer: typeof import('@opentui/core/testing')['createTestRenderer']

  beforeAll(async () => {
    ui = await import('../../../../src/sea/opentui.mts')
    const testing = await import('@opentui/core/testing')
    createTestRenderer = testing.createTestRenderer
    ui.openNativePromptLibrary(
      'test renderer uses its platform library',
      () => displayCommand,
    )
  })

  afterAll(() => ui.closeNativePromptLibrary())
  beforeEach(() => {
    vi.stubEnv('SSH_CONNECTION', 'fixture')
  })
  afterEach(() => {
    createCliRenderer.mockReset()
    vi.unstubAllEnvs()
  })

  async function createScreen(width = 100, height = 34) {
    const test = await createTestRenderer({
      ...testFrames,
      width,
      height,
      useMouse: true,
      kittyKeyboard: true,
    })
    createCliRenderer.mockResolvedValueOnce(test.renderer)
    return test
  }

  it('updates table details as selection moves and closes on quit', async () => {
    await using test = await createScreen()
    const selection = ui.showNativeTable(
      screenTitles.auditLog,
      [
        ['id-a', 'Dec 01', 'alpha', 'main'],
        ['id-b', 'Dec 02', 'beta', 'dev'],
      ],
      index => `Details for ${index === 0 ? 'alpha' : 'beta'}`,
      save,
    )
    expect(
      await test.waitForFrame(frame => frame.includes('Details for alpha')),
    ).toContain('Event')
    test.mockInput.pressArrow('down')
    await test.waitForFrame(frame => frame.includes('Details for beta'))
    test.mockInput.pressEnter()
    await test.waitForFrame(frame => !/Event +Actor/u.test(frame))
    test.mockInput.pressEscape()
    await test.waitForFrame(frame => /Event +Actor/u.test(frame))
    test.renderer.emit('theme_mode', 'light')
    test.mockInput.pressKey('q')
    await expect(selection).resolves.toBeUndefined()
  })

  it('sorts by number, keeps the active event and fits a dragged column', async () => {
    await using test = await createScreen(120)
    const selection = ui.showNativeTable(
      screenTitles.auditLog,
      [
        ['id-a', '2026-12-10', 'Alert 10', 'alice'],
        ['id-b', '2026-12-12', 'Alert 2', 'bob'],
      ],
      index => 'Record ' + index,
      save,
    )
    const initial = await test.waitForFrame(frame => frame.includes('Record 0'))
    const event = position(initial, 'Event')
    await test.mockMouse.click(...event, ...leftClick)
    const sorted = await test.waitForFrame(frame => frame.includes('Event ↑'))
    expect(sorted.indexOf('Alert 2')).toBeLessThan(sorted.indexOf('Alert 10'))
    expect(sorted).toContain('Record 0')
    await test.mockMouse.click(...event, ...leftClick)
    const reversed = await test.waitForFrame(frame => frame.includes('Event ↓'))
    expect(reversed.indexOf('Alert 10')).toBeLessThan(
      reversed.indexOf('Alert 2'),
    )
    test.mockInput.pressArrow('down')
    await test.waitForFrame(frame => frame.includes('Record 1'))
    const [actor, y] = position(reversed, 'Actor')
    await test.mockMouse.drag(actor - 2, y, actor + 2, y, ...leftClick)
    await test.flush()
    const dragged = test.captureCharFrame()
    expect(position(dragged, 'Actor')[0]).toBe(actor + 4)
    // Two separate clicks in the same gap must not trigger a fit.
    await test.mockMouse.click(actor - 3, y, ...leftClick)
    await test.mockMouse.click(actor + 2, y, ...leftClick)
    await test.flush()
    expect(position(test.captureCharFrame(), 'Actor')[0]).toBe(actor + 4)
    await test.mockMouse.click(actor + 2, y, ...leftClick)
    await test.flush()
    const fitted = test.captureCharFrame()
    expect(position(fitted, 'Actor')[0]).toBe(event[0] + 'Alert 10'.length + 2)
    expect(fitted).toContain('Alert 10')
    expect(fitted).toContain('Record 1')
    test.mockInput.pressKey('q')
    await expect(selection).resolves.toBeUndefined()
  })

  it('keeps recent dates and the active report row intact after a resize', async () => {
    await using test = await createScreen(120)
    const selection = ui.showNativeTable(
      screenTitles.auditLog,
      [
        ['id-a', '2026-12-10', 'alpha', 'sam'],
        ['id-b', '12.5 hr. ago', 'beta', 'lee'],
      ],
      index => 'Record ' + index,
      save,
      index => (index === 0 ? '2026-12-10T12:00:00Z' : '2026-12-12T12:00:00Z'),
    )
    const initial = await test.waitForFrame(frame => frame.includes('Record 0'))
    await test.mockMouse.click(...position(initial, 'When'), ...leftClick)
    const sorted = await test.waitForFrame(frame => frame.includes('When ↑'))
    expect(sorted.indexOf('alpha')).toBeLessThan(sorted.indexOf('beta'))
    expect(sorted).toContain('Record 0')
    await test.mockMouse.click(...position(sorted, ' ↑'), ...leftClick)
    const reversed = await test.waitForFrame(frame => frame.includes('When ↓'))
    expect(reversed.indexOf('beta')).toBeLessThan(reversed.indexOf('alpha'))
    expect(reversed).toContain('Record 0')
    test.mockInput.pressArrow('up')
    const wide = await test.waitForFrame(frame => frame.includes('Record 1'))
    expect(wide).toContain('12.5 hr. ago')
    test.resize(84, 34)
    await test.flush()
    const narrow = test.captureCharFrame()
    expect(narrow).toContain('12.5 hr. ago')
    expect(narrow).toContain('Record 1')
    test.mockInput.pressKey('q')
    await expect(selection).resolves.toBeUndefined()
  })

  it('fits wide characters and keeps combining marks with their letters', async () => {
    await using test = await createScreen()
    const { widthMethod } = test.renderer
    expect(ui.fitReportCell('hello', 0, widthMethod)).toBe('')
    expect(ui.fitReportCell('界', 0, widthMethod)).toBe('')
    expect(ui.fitReportCell('ab界c', 4, widthMethod)).toBe('ab… ')
    expect(ui.fitReportCell('ab界c', 4, widthMethod, false)).toBe('ab…')
    expect(ui.fitReportCell('界c', 4, widthMethod)).toBe('界c ')
    expect(ui.fitReportCell('e\u0301abc', 3, widthMethod)).toBe('e\u0301a…')
  })

  it('expands long threat fields independently and resets them on selection', async () => {
    await using test = await createScreen(120)
    const selection = ui.showNativeTable(
      screenTitles.threatFeed,
      [
        ['npm', 'alpha', '1', 'malware', 'today'],
        ['npm', 'beta', '2', 'malware', 'today'],
      ],
      () =>
        'Package:      npm:demo-long-name-for-a-package@1.2.3\nThreat URL:   https://example.org/security/notice/page.html',
      save,
    )
    const collapsed = await test.waitForFrame(frame =>
      frame.includes('Threat URL:'),
    )
    expect(collapsed.match(/…/gu)).toHaveLength(2)
    await test.mockMouse.click(...position(collapsed, 'Package:'), ...leftClick)
    const name = await test.waitForFrame(frame => frame.includes('@1.2.3'))
    expect(name).not.toContain('page.html')
    await test.mockMouse.click(...position(name, 'Threat URL:'), ...leftClick)
    const both = await test.waitForFrame(frame => frame.includes('page.html'))
    expect(both).toContain('@1.2.3')
    const heading = position(both, 'Package')
    await test.mockMouse.click(...heading, ...leftClick)
    await test.waitForFrame(frame => frame.includes('Package ↑'))
    await test.mockMouse.click(...heading, ...leftClick)
    const reversed = await test.waitForFrame(frame =>
      frame.includes('Package ↓'),
    )
    expect(reversed).toContain('@1.2.3')
    expect(reversed).toContain('page.html')
    await test.mockMouse.click(...position(reversed, '@1.2.3'), ...leftClick)
    const link = await test.waitForFrame(frame => !frame.includes('@1.2.3'))
    expect(link).toContain('page.html')
    test.mockInput.pressEnter()
    await test.waitForFrame(frame => frame.includes('@1.2.3'))
    test.mockInput.pressEscape()
    const returned = await test.waitForFrame(frame => frame.includes('…'))
    expect(returned.match(/…/gu)).toHaveLength(2)
    await test.mockMouse.click(
      ...position(returned, 'Threat URL:'),
      ...leftClick,
    )
    await test.waitForFrame(frame => frame.includes('page.html'))
    test.mockInput.pressArrow('down')
    await test.waitForFrame(
      frame => frame.includes('Threat URL:') && !frame.includes('page.html'),
    )
    test.mockInput.pressEnter()
    const full = await test.waitForFrame(frame => frame.includes('page.html'))
    expect(full).toContain('@1.2.3')
    test.mockInput.pressKey('q')
    await expect(selection).resolves.toBeUndefined()
  })

  it('rejects a screen-render error after restoring the terminal', async () => {
    await using test = await createScreen()
    const failure = new Error('Could not render repository details')
    const selection = ui.showNativeTable(
      screenTitles.auditLog,
      [['id-a', 'Dec 01', 'alpha', 'main']],
      () => {
        throw failure
      },
      save,
    )
    await expect(selection).rejects.toBe(failure)
    expect(test.renderer.isDestroyed).toBe(true)
  })

  it('shows validation feedback and submits a corrected input', async () => {
    await using test = await createScreen()
    const selection = ui.showNativePrompt(
      {
        kind: 'input',
        message: 'Organization name',
        defaultValue: 'fixture',
        required: true,
        validate: value => value === 'fixtures' || 'Name must be fixtures',
      },
      new AbortController().signal,
    )
    await test.waitForFrame(frame => frame.includes('Organization name'))
    test.mockInput.pressEnter()
    await test.waitForFrame(frame => frame.includes('Name must be fixtures'))
    test.mockInput.pressTab()
    await test.mockInput.typeText('s')
    test.mockInput.pressEnter()
    await expect(selection).resolves.toBe('fixtures')
  })

  it('keeps the approved choice and shows the next commands after sign-in', async () => {
    await using test = await createScreen()
    const signIn = vi.fn(async () => ({ org: 'example' }))
    const result = ui.showLogin(signIn, new AbortController().signal)
    await test.waitForFrame(frame => frame.includes('Continue in browser'))
    test.mockInput.pressKey('q', { ctrl: true })
    test.mockInput.pressArrow('up')
    await test.waitForFrame(frame =>
      frame.includes('❯ Upload and compare scans'),
    )
    test.mockInput.pressEnter()
    await test.waitForFrame(frame => frame.includes('Signed in to example.'))
    test.renderer.emit('theme_mode', 'light')
    await test.flush()
    const done = test.captureCharFrame()
    expect(done).toContain('✓ Upload and compare scans')
    expect(done).toContain('Run socket scan create')
    expect(done).not.toContain('Cancel')
    test.mockInput.pressEnter()
    await expect(result).resolves.toEqual({ org: 'example' })
    expect(signIn).toHaveBeenCalledExactlyOnceWith(
      'scan',
      expect.anything(),
      expect.any(Function),
    )
  })

  it('locks the access choice while signing in and cancels from the mouse', async () => {
    await using test = await createScreen()
    const controller = new AbortController()
    let approve!: (result: { org: string }) => void
    const approval = new Promise<{ org: string }>(resolve => {
      approve = resolve
    })
    const signIn = vi.fn(
      (_access: string, _signal: AbortSignal, ready: (url: string) => void) => {
        ready('https://example.org/sign-in')
        return approval
      },
    )
    const result = ui.showLogin(signIn, controller.signal)
    const frame = await test.waitForFrame(value =>
      value.includes('Continue in browser'),
    )
    const scanRow = position(frame, 'Upload and compare scans')
    await test.mockMouse.moveTo(...scanRow)
    await test.mockMouse.moveTo(...position(frame, 'Access level?'))
    await test.mockMouse.moveTo(...scanRow)
    await test.mockMouse.pressDown(...scanRow)
    await test.flush()
    expect(test.captureCharFrame()).toContain('❯ Read alerts')
    // A terminal can send the release to the pressed row without sending
    // a move first. The release coordinates still have to be inside it.
    const { MouseEvent, Renderable } = await import('@opentui/core')
    const target = Renderable.renderablesByNumber.get(
      test.renderer.hitTest(...scanRow),
    )!
    const [x, y] = position(frame, 'Read alerts')
    target.processMouseEvent(
      new MouseEvent(target, {
        type: 'up',
        button: 0,
        x,
        y,
        modifiers: { shift: false, alt: false, ctrl: false },
      }),
    )
    await test.mockMouse.release(x, y)
    await test.flush()
    expect(test.captureCharFrame()).toContain('❯ Read alerts')
    await test.mockMouse.moveTo(...scanRow)
    await test.mockMouse.drag(
      ...scanRow,
      ...position(frame, 'Access level?'),
      ...leftClick,
    )
    await test.flush()
    expect(test.captureCharFrame()).toContain('❯ Read alerts')
    await test.mockMouse.click(...scanRow, ...leftClick)
    await test.waitForFrame(value =>
      value.includes('❯ Upload and compare scans'),
    )
    const button = position(test.captureCharFrame(), 'Continue in browser')
    await test.mockMouse.drag(...button, 75, button[1], ...leftClick)
    expect(signIn).not.toHaveBeenCalled()
    await test.mockMouse.click(...button, ...leftClick)
    const pending = await test.waitForFrame(value => value.includes('Cancel'))
    expect(signIn).toHaveBeenCalledExactlyOnceWith(
      'scan',
      expect.anything(),
      expect.any(Function),
    )
    await test.mockMouse.click(
      ...position(pending, 'Read alerts'),
      ...leftClick,
    )
    test.mockInput.pressEnter()
    await test.flush()
    expect(test.captureCharFrame()).toContain('✓ Upload and compare scans')
    expect(signIn).toHaveBeenCalledOnce()
    await test.mockMouse.click(...position(pending, 'Cancel'), ...leftClick)
    await expect(result).resolves.toBeUndefined()
    expect(signIn.mock.calls[0]![1].aborted).toBe(true)
    // A late URL callback must leave the closed renderer alone.
    signIn.mock.calls[0]![2]('https://example.org/late')
    approve({ org: 'late' })
  })

  it.each(['q', 'Escape'])('cancels pending sign-in with %s', async key => {
    await using test = await createScreen()
    const signIn = vi.fn(
      (_access: string, _signal: AbortSignal) => new Promise<never>(() => {}),
    )
    const result = ui.showLogin(signIn, new AbortController().signal)
    await test.waitForFrame(value => value.includes('Continue in browser'))
    test.mockInput.pressEnter()
    await test.waitForFrame(value => value.includes('q/esc Cancel'))
    if (key === 'Escape') {
      test.mockInput.pressEscape()
    } else {
      test.mockInput.pressKey('q')
    }
    await expect(result).resolves.toBeUndefined()
    expect(signIn.mock.calls[0]![1].aborted).toBe(true)
  })

  it.each(['throw', 'reject'])(
    'closes the login screen when sign-in fails via %s',
    async mode => {
      await using test = await createScreen()
      const result = ui.showLogin(() => {
        const error = new Error('Sign-in timed out.')
        if (mode === 'throw') {
          throw error
        }
        return Promise.reject(error)
      }, new AbortController().signal)
      await test.waitForFrame(value => value.includes('Access level?'))
      test.mockInput.pressEnter()
      await expect(result).resolves.toEqual({ error: 'Sign-in timed out.' })
      expect(test.renderer.isDestroyed).toBe(true)
    },
  )

  it('opens the action on the default card and returns its index', async () => {
    await using test = await createScreen(80, 20)
    const selection = ui.showNativePrompt(
      {
        kind: 'select',
        message: 'Choose a scan',
        options: [],
        selectedIndex: 1,
        startChoices: {
          question: 'Which scan?',
          title: 'Setup',
          action: 'Begin',
          choices: [
            { label: 'Local', value: 'create' },
            { label: 'GitHub', value: 'github' },
          ],
        },
      },
      new AbortController().signal,
    )
    const frame = await test.waitForFrame(value => value.includes('Begin'))
    expect(frame).toContain('❯ GitHub')
    expect(position(frame, 'Begin')[1]).toBeGreaterThan(
      position(frame, 'GitHub')[1],
    )
    test.mockInput.pressEnter()
    await expect(selection).resolves.toBe(1)
  })

  it('presents choices and returns the highlighted option', async () => {
    await using test = await createScreen(50, 12)
    const selection = ui.showNativePrompt(
      {
        kind: 'select',
        message: 'Select a repository',
        options: [
          { name: 'alpha', description: 'Primary repository' },
          { name: 'beta', description: 'Secondary repository' },
        ],
        selectedIndex: 1,
      },
      new AbortController().signal,
    )
    const frame = await test.waitForFrame(frame =>
      frame.includes('Secondary repository'),
    )
    expect(frame).toContain('Select a repository')
    test.mockInput.pressEnter()
    await expect(selection).resolves.toBe(1)
  })

  it('masks password characters and closes when the prompt is aborted', async () => {
    await using test = await createScreen()
    const controller = new AbortController()
    const prompt = {
      kind: 'password' as const,
      message: 'Enter a token',
      defaultValue: '',
      required: true,
    }
    const selection = ui.showNativePrompt(prompt, controller.signal)
    await test.waitForFrame(frame => frame.includes('(input hidden)'))
    await test.mockInput.typeText('testvalue')
    const frame = await test.waitForFrame(frame => frame.includes('•••••••••'))
    expect(frame).not.toContain('testvalue')
    controller.abort()
    await expect(selection).resolves.toBeUndefined()
    await expect(
      ui.showNativePrompt(prompt, controller.signal),
    ).resolves.toBeUndefined()
  })

  it('renders the plain terminal help header and handles the quit key', async () => {
    await using test = await createScreen()
    const help = ui.browseHelp(
      [{ title: 'Scan', lines: ['Choose a scan command'] }],
      'Socket CLI help',
      undefined,
      false,
      'socket --help',
      { SSH_CONNECTION: 'fixture' },
      undefined,
    )
    const frame = await test.waitForFrame(frame =>
      frame.includes('Choose a scan command'),
    )
    expect(frame).toContain('Socket CLI help')
    test.mockInput.pressKey('q')
    await expect(help).resolves.toBe(true)
  })

  it.each(['blocks', 'kitty'] as const)(
    'renders help with the %s logo and exits on q',
    async mode => {
      await using test = await createScreen()
      const { getHelpLogo } = await import(
        '../../../../src/utils/terminal/header/render.mts'
      )
      const output = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true)
      try {
        const help = ui.browseHelp(
          [{ title: 'Scan', lines: ['Choose a scan command'] }],
          'Socket CLI help',
          mode === 'kitty' ? getHelpLogo() : undefined,
          false,
          'socket --help',
          { SSH_CONNECTION: 'fixture' },
          mode === 'blocks' ? { color: false } : undefined,
        )
        const frame = await test.waitForFrame(frame =>
          frame.includes('Choose a scan command'),
        )
        expect(frame).toContain('Socket CLI help')
        test.mockInput.pressKey('q')
        await expect(help).resolves.toBe(true)
      } finally {
        output.mockRestore()
      }
    },
  )

  it('explains empty results in the table and dashboard', async () => {
    await using table = await createScreen()
    const selection = ui.showNativeTable(
      screenTitles.auditLog,
      [],
      () => '',
      save,
    )
    await table.waitForFrame(frame => frame.includes('(no results)'))
    table.renderer.emit('theme_mode', 'light')
    table.mockInput.pressKey('q')
    await expect(selection).resolves.toBeUndefined()

    await using charts = await createScreen()
    const dashboard = ui.showAnalyticsDashboard([], {}, save)
    await charts.waitForFrame(frame =>
      frame.includes('No alerts for this period'),
    )
    charts.mockInput.pressKey('q')
    await dashboard
  })

  it('expands alert types and changes dashboard chart scale', async () => {
    await using test = await createScreen(124, 42)
    vi.stubEnv('NO_MOTION', undefined)
    const picker = vi
      .spyOn(
        await import('../../../../src/sea/save-picker.mts'),
        'pickDestination',
      )
      .mockResolvedValue(undefined)
    const dashboard = ui.showAnalyticsDashboard(
      [
        {
          severity: 'critical',
          title: 'Critical alerts',
          values: { 'Dec 01': 2, 'Dec 02': 3, 'Dec 03': 4 },
        },
        {
          severity: 'high',
          title: 'High alerts',
          heading: 'Main branch',
          values: { 'Dec 01': 0, 'Dec 02': 8, 'Dec 03': 6 },
        },
        { severity: 'medium', title: 'Medium alerts', values: {} },
      ],
      { vuln: 10, malware: 4, unmaintained: 2 },
      save,
    )
    const initial = await test.waitForFrame(frame =>
      frame.includes('Critical alerts'),
    )
    expect(initial).toContain('Vulnerabilities')
    expect(initial).toContain('Malware')
    expect(initial).not.toContain('unmaintained')
    await vi.waitFor(
      async () => {
        await test.renderOnce()
        expect(test.captureCharFrame()).toContain('━')
      },
      { interval: 40 },
    )
    const charts = test.renderer.currentFocusedRenderable
    const csv = initial.split('\n')
    const row = csv.findIndex(line => line.includes('csv 💾'))
    await test.mockMouse.click(csv[row]!.indexOf('csv 💾'), row, ...leftClick)
    await expect.poll(() => picker.mock.calls.length).toBe(1)
    expect(test.renderer.currentFocusedRenderable).toBe(charts)
    test.mockInput.pressTab()
    const title = test.renderer.currentFocusedRenderable
    expect(title).not.toBe(charts)
    const focusColor = () =>
      test
        .captureSpans()
        .lines.flatMap(line => line.spans)
        .find(span => span.text.includes('Top alert types'))?.bg
    await test.renderOnce()
    const dark = focusColor()
    test.renderer.emit('theme_mode', 'light')
    await test.renderOnce()
    expect(focusColor()).not.toEqual(dark)
    test.renderer.emit('theme_mode', 'dark')
    test.mockInput.pressEnter()
    await test.waitForFrame(frame => frame.includes('unmaintained'))
    test.mockInput.pressKey(' ')
    await test.waitForFrame(frame => !frame.includes('unmaintained'))
    test.mockInput.pressTab()
    const link = test.renderer.currentFocusedRenderable
    expect(link).not.toBe(title)
    test.mockInput.pressTab()
    expect(test.renderer.currentFocusedRenderable).toBe(charts)
    test.mockInput.pressTab({ shift: true })
    expect(test.renderer.currentFocusedRenderable).toBe(link)
    test.mockInput.pressEnter()
    await expect.poll(() => picker.mock.calls.length).toBe(2)
    await vi.waitFor(() =>
      expect(test.renderer.currentFocusedRenderable).toBe(charts),
    )
    picker.mockRestore()
    const rows = initial.split('\n')
    const heading = rows.findIndex(row => row.includes('▶ Top alert types'))
    await test.mockMouse.click(
      rows[heading]!.indexOf('▶'),
      heading,
      ...leftClick,
    )
    await test.waitForFrame(frame => frame.includes('▼ Top alert types'))
    test.mockInput.pressKey(
      'a',
      process.platform === 'darwin' ? { super: true } : { ctrl: true },
    )
    await test.waitForFrame(frame => frame.includes('▶ Top alert types'))
    test.renderer.emit('theme_mode', 'light')

    expect(criticalChart(initial)).toContain('8 ┤')
    test.mockInput.pressKey('=')
    await test.waitForFrame(frame => !criticalChart(frame).includes('8 ┤'))
    test.mockInput.pressKey('-', { ctrl: true })
    await test.renderOnce()
    expect(criticalChart(test.captureCharFrame())).not.toContain('8 ┤')
    test.mockInput.pressKey('-')
    await test.waitForFrame(frame => criticalChart(frame).includes('8 ┤'))
    test.mockInput.pressKey('q')
    await dashboard
  })
  it('closes a prompt aborted while its renderer is being created', async () => {
    await using test = await createTestRenderer({ width: 50, height: 15 })
    const controller = new AbortController()
    createCliRenderer.mockImplementationOnce(async () => {
      controller.abort()
      return test.renderer
    })
    const prompt = ui.showNativePrompt(
      {
        kind: 'input',
        message: 'Repository',
        defaultValue: '',
        required: true,
      },
      controller.signal,
    )
    await expect(prompt).resolves.toBeUndefined()
    expect(test.renderer.isDestroyed).toBe(true)
  })

  it('renders the table without a command label when no command is available', async () => {
    displayCommand = ''
    try {
      await using test = await createScreen()
      const selection = ui.showNativeTable(
        screenTitles.auditLog,
        [['id-a', 'Dec 01', 'alpha', 'main']],
        () => 'Details for alpha',
        save,
      )
      const frame = await test.waitForFrame(value =>
        value.includes('Details for alpha'),
      )
      expect(frame).not.toContain('socket fixture')
      test.mockInput.pressKey('q')
      await expect(selection).resolves.toBeUndefined()
    } finally {
      displayCommand = 'socket fixture'
    }
  })

  it('copies the displayed command only with the terminal mouse modifier', async () => {
    await using test = await createScreen()
    const clipboard = vi
      .spyOn(test.renderer, 'copyToClipboardOSC52')
      .mockReturnValue(true)
    const selection = ui.showNativeTable(
      screenTitles.auditLog,
      [['id-a', 'Dec 01', 'alpha', 'main']],
      () => '',
      save,
    )
    const frame = await test.waitForFrame(value =>
      value.includes('socket fixture'),
    )
    const rows = frame.split('\n')
    const y = rows.findIndex(row => row.includes('socket fixture'))
    const x = rows[y]!.indexOf('socket fixture')
    await test.mockMouse.click(x, y, ...leftClick)
    expect(clipboard).not.toHaveBeenCalled()
    await checkCopyFeedback(
      test,
      x,
      y,
      { ctrl: true },
      'copied',
      'socket fixture',
    )
    expect(clipboard).toHaveBeenCalledExactlyOnceWith('socket fixture')
    test.mockInput.pressKey('q')
    await expect(selection).resolves.toBeUndefined()
  })
  it('sets and restores the terminal title when a report has a graphics header', async ({
    onTestFinished,
  }) => {
    await using test = await createScreen()
    const setTitle = vi
      .spyOn(test.renderer, 'setTerminalTitle')
      .mockImplementation(() => {})
    onTestFinished(() => setTitle.mockRestore())
    const { getHelpLogo } = await import(
      '../../../../src/utils/terminal/header/render.mts'
    )
    ui.openNativePromptLibrary(
      'test renderer uses its platform library',
      () => 'socket audit-log',
      () => ({
        animate: false,
        details: 'socket audit-log · cwd: fixture',
        graphics: getHelpLogo(),
        color: true,
        env: { SSH_CONNECTION: 'fixture' },
      }),
    )
    const output = vi.spyOn(process, 'stdout', 'get').mockReturnValue(
      Object.create(process.stdout, {
        isTTY: { value: true },
        write: { value: vi.fn(() => true) },
      }),
    )
    const write = process.stdout.write
    onTestFinished(() => {
      output.mockRestore()
      ui.openNativePromptLibrary(
        'test renderer uses its platform library',
        () => displayCommand,
      )
    })
    const report = ui.showNativeTable(
      screenTitles.auditLog,
      [['id', 'Dec 01', 'first event', 'user']],
      () => 'Report body',
      save,
    )
    await test.waitForFrame(frame => frame.includes('Report body'))
    test.mockInput.pressEscape()
    await report
    expect(setTitle).toHaveBeenCalledWith(screenTitles.auditLog)
    expect(write).toHaveBeenCalledWith('\x1b[22;0t')
    expect(write).toHaveBeenCalledWith('\x1b[23;0t')
  })
})
