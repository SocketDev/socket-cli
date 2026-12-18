import { isBuiltin } from 'node:module'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { TestRendererSetup } from '@opentui/core/testing'

const { createCliRenderer } = vi.hoisted(() => ({
  createCliRenderer: vi.fn<() => Promise<TestRendererSetup['renderer']>>(),
}))

vi.mock('@opentui/core', async original => ({
  ...(await original<typeof import('@opentui/core')>()),
  createCliRenderer,
  setRenderLibPath: vi.fn(),
}))

describe.skipIf(!isBuiltin('node:ffi'))('OpenTUI screens', () => {
  let ui: typeof import('../../../../src/sea/opentui.mts')
  let createTestRenderer: typeof import('@opentui/core/testing')['createTestRenderer']

  beforeAll(async () => {
    ui = await import('../../../../src/sea/opentui.mts')
    const testing = await import('@opentui/core/testing')
    createTestRenderer = testing.createTestRenderer
    ui.openNativePromptLibrary(
      'test renderer uses its platform library',
      () => 'socket fixture',
    )
  })

  afterAll(() => ui.closeNativePromptLibrary())

  async function createScreen(width = 100, height = 34) {
    const test = await createTestRenderer({ width, height, useMouse: true })
    createCliRenderer.mockResolvedValueOnce(test.renderer)
    return test
  }

  it('updates table details as selection moves and returns the selected row', async () => {
    await using test = await createScreen()
    const selection = ui.showNativeTable(
      'Repositories',
      ['Name', 'Branch'],
      [
        ['alpha', 'main'],
        ['beta', 'dev'],
      ],
      index => `Details for ${index === 0 ? 'alpha' : 'beta'}`,
    )
    expect(
      await test.waitForFrame(frame => frame.includes('Details for alpha')),
    ).toContain('Name  │  Branch')
    test.mockInput.pressArrow('down')
    await test.waitForFrame(frame => frame.includes('Details for beta'))
    test.mockInput.pressEnter()
    await expect(selection).resolves.toBe(1)
  })

  it('rejects a screen-render error after restoring the terminal', async () => {
    await using test = await createScreen()
    const failure = new Error('Could not render repository details')
    const selection = ui.showNativeTable(
      'Repositories',
      ['Name'],
      [['alpha']],
      () => {
        throw failure
      },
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
    const selection = ui.showNativeTable('Repositories', ['Name'], [], () => '')
    await table.waitForFrame(frame => frame.includes('(no results)'))
    table.mockInput.pressKey('q')
    await expect(selection).resolves.toBeUndefined()

    await using charts = await createScreen()
    const dashboard = ui.showAnalyticsDashboard([], {})
    await charts.waitForFrame(frame =>
      frame.includes('No alerts for this period'),
    )
    charts.mockInput.pressKey('q')
    await dashboard
  })

  it('expands alert types and changes dashboard chart scale', async () => {
    await using test = await createScreen(124, 42)
    const dashboard = ui.showAnalyticsDashboard(
      [
        {
          title: 'Critical alerts',
          values: { 'Dec 01': 2, 'Dec 02': 3, 'Dec 03': 4 },
        },
        {
          title: 'High alerts',
          heading: 'Main branch',
          values: { 'Dec 01': 0, 'Dec 02': 8, 'Dec 03': 6 },
        },
        { title: 'Medium alerts', values: {} },
      ],
      { vuln: 10, malware: 4, unmaintained: 2 },
    )
    const initial = await test.waitForFrame(frame =>
      frame.includes('Critical alerts'),
    )
    expect(initial).toContain('Vulnerabilities')
    expect(initial).toContain('Malware')
    expect(initial).not.toContain('unmaintained')
    test.mockInput.pressKey('a')
    await test.waitForFrame(frame => frame.includes('unmaintained'))
    test.mockInput.pressKey('=')
    await test.waitForFrame(frame => frame.includes('⊖'))
    test.mockInput.pressKey('-')
    await test.waitForFrame(frame => frame.includes('⊕'))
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

  it('copies the displayed command only with the terminal mouse modifier', async () => {
    await using test = await createScreen()
    const clipboard = vi
      .spyOn(test.renderer, 'copyToClipboardOSC52')
      .mockReturnValue(true)
    const selection = ui.showNativeTable(
      'Repositories',
      ['Name'],
      [['alpha']],
      () => '',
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
    test.mockInput.pressKey('q')
    await expect(selection).resolves.toBeUndefined()
  })
})
