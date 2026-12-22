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

import { imageTable } from '../../../../src/commands/optimize/images/report.mts'
import { copyFeedbackMs } from '../../../../src/utils/terminal/header/art.mts'
import { screenTitles } from '../../../../src/utils/terminal/screen-titles.mts'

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
    await test.waitForFrame(frame => !frame.includes('Events · 2'))
    test.mockInput.pressEscape()
    await test.waitForFrame(frame => frame.includes('Events · 2'))
    test.renderer.emit('theme_mode', 'light')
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
      value.includes('Open browser'),
    )
    function position(content: string, label: string): [number, number] {
      const lines = content.split('\n')
      const y = lines.findIndex(line => line.includes(label))
      expect(y).toBeGreaterThanOrEqual(0)
      return [lines[y]!.indexOf(label) + 1, y]
    }
    const button = position(frame, 'Open browser')
    const scanRow = position(frame, 'Upload and compare scans')
    await test.mockMouse.moveTo(...scanRow)
    await test.mockMouse.pressDown(...scanRow)
    await test.flush()
    expect(test.captureCharFrame()).toContain('❯ Read alerts')
    await test.mockMouse.release(...position(frame, 'Read alerts'))
    await test.flush()
    expect(test.captureCharFrame()).toContain('❯ Read alerts')
    await test.mockMouse.click(...scanRow)
    await test.waitForFrame(value =>
      value.includes('❯ Upload and compare scans'),
    )
    await test.mockMouse.drag(...button, 75, button[1])
    expect(signIn).not.toHaveBeenCalled()
    await test.mockMouse.click(...button)
    const pending = await test.waitForFrame(value => value.includes('Cancel'))
    expect(signIn).toHaveBeenCalledExactlyOnceWith(
      'scan',
      expect.anything(),
      expect.any(Function),
    )
    await test.mockMouse.click(...position(pending, 'Read alerts'))
    test.mockInput.pressEnter()
    await test.flush()
    expect(test.captureCharFrame()).toContain('✓ Upload and compare scans')
    expect(signIn).toHaveBeenCalledOnce()
    await test.mockMouse.click(...position(pending, 'Cancel'))
    await expect(result).resolves.toBeUndefined()
    expect(signIn.mock.calls[0]![1].aborted).toBe(true)
    approve({ org: 'late' })
  })

  it.each(['q', 'Escape'])('cancels pending sign-in with %s', async key => {
    await using test = await createScreen()
    const signIn = vi.fn(
      (_access: string, _signal: AbortSignal) => new Promise<never>(() => {}),
    )
    const result = ui.showLogin(signIn, new AbortController().signal)
    await test.waitForFrame(value => value.includes('Open browser'))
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

  it('closes the login screen before reporting a failed browser sign-in', async () => {
    await using test = await createScreen()
    const result = ui.showLogin(async () => {
      throw new Error('Sign-in timed out.')
    }, new AbortController().signal)
    await test.waitForFrame(value => value.includes('Access level?'))
    test.mockInput.pressEnter()
    await expect(result).resolves.toEqual({ error: 'Sign-in timed out.' })
    expect(test.renderer.isDestroyed).toBe(true)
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
    const csv = initial.split('\n')
    const row = csv.findIndex(line => line.includes('csv 💾'))
    await test.mockMouse.click(csv[row]!.indexOf('csv 💾'), row)
    await expect.poll(() => picker.mock.calls.length).toBe(1)
    picker.mockRestore()
    const rows = initial.split('\n')
    const heading = rows.findIndex(row => row.includes('▶ Top alert types'))
    await test.mockMouse.click(rows[heading]!.indexOf('▶'), heading)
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
    await test.mockMouse.click(x, y)
    expect(clipboard).not.toHaveBeenCalled()
    await test.mockMouse.click(x, y, 0, { modifiers: { ctrl: true } })
    expect(clipboard).toHaveBeenCalledExactlyOnceWith('socket fixture')
    await test.waitForFrame(value => value.includes('copied'))
    await vi.waitFor(
      async () => {
        await test.renderOnce()
        expect(test.captureCharFrame()).toContain('socket fixture')
      },
      { timeout: copyFeedbackMs + 1000 },
    )
    test.mockInput.pressKey('q')
    await expect(selection).resolves.toBeUndefined()
  })
  it('keeps image preview and save controls usable after a resize', async ({
    onTestFinished,
  }) => {
    await using test = await createScreen(115, 30)
    const table = imageTable(
      [
        {
          file: 'logo.svg',
          before: 100,
          after: 75,
          status: 'preview',
          message: 'Verified pixels',
        },
      ],
      false,
      '.',
      'interactive',
    )
    const source = vi.fn(async () => ({
      width: 1,
      height: 1,
      originalWidth: 12,
      originalHeight: 12,
      data: Uint8Array.of(220, 50, 105, 255),
    }))
    let finishUpdate!: (value: typeof table) => void
    const pending = new Promise<typeof table>(resolve => {
      finishUpdate = resolve
    })
    const update = vi.fn(() => pending)
    const { SelectRenderable } = await import('@opentui/core')
    const picker = vi
      .spyOn(
        await import('../../../../src/sea/save-picker.mts'),
        'pickDestination',
      )
      .mockResolvedValue('/tmp')
    onTestFinished(() => picker.mockRestore())
    const report = ui.showImageReport(table, save, source, update)
    await test.waitForFrame(frame => frame.includes('logo.svg'))
    expect(source).toHaveBeenCalledWith('logo.svg')
    test.resize(56, 22)
    await test.waitForFrame(frame => frame.includes('12 × 12'))
    test.renderer.emit('theme_mode', 'light')
    const nodes = [test.renderer.root]
    let list: InstanceType<typeof SelectRenderable> | undefined
    while (nodes.length && !list) {
      const node = nodes.pop()!
      for (const child of node.getChildren()) {
        if (child instanceof SelectRenderable) {
          list = child
          break
        }
        nodes.push(child)
      }
    }
    expect(list).toBeDefined()
    await test.mockMouse.moveTo(list!.x + 2, list!.y + 1)
    test.mockInput.pressEnter()
    await expect.poll(() => update.mock.calls.length).toBe(1)
    test.mockInput.pressKey('q')
    await expect(report).resolves.toBeUndefined()
    finishUpdate(table)
    await pending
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
