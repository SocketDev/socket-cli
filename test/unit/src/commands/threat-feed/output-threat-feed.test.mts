import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import {
  outputThreatFeed,
  threatFeedTable,
} from '../../../../../src/commands/threat-feed/output-threat-feed.mts'
import { logger } from '../../../../../src/utils/logger.mts'

import type { showNativeTable } from '../../../../../src/sea/opentui.mts'

const blessed = vi.hoisted(() => {
  const updateDetails = vi.fn()
  const screen = {
    append: vi.fn(),
    destroy: vi.fn(),
    key: vi.fn<(keys: string[], handle: () => void) => void>(),
    render: vi.fn(),
  }
  const table = {
    focus: vi.fn(),
    rows: {
      on: vi.fn<(event: string, handle: () => void) => void>(),
      selected: 0,
    },
    setData: vi.fn(),
  }
  const widgets = {
    'blessed/lib/widgets/screen.js': function Screen() {
      return screen
    },
    'blessed-contrib/lib/widget/table.js': function Table() {
      return table
    },
    'blessed/lib/widgets/box.js': function Box() {
      return { setContent: updateDetails }
    },
  }
  const require = (name: keyof typeof widgets) => widgets[name]
  return { require, screen, table, updateDetails }
})
vi.mock('node:module', async importOriginal => {
  const actual = await importOriginal<typeof import('node:module')>()
  return { ...actual, createRequire: () => blessed.require }
})

const table = vi.hoisted(() => vi.fn<typeof showNativeTable>())
vi.mock('../../../../../src/sea/native-ui.mts', () => ({
  withNativeUi: (use: (ui: { showNativeTable: typeof table }) => unknown) =>
    use({ showNativeTable: table }),
}))

const results = ['first', 'second'].map((name, id) => ({
  createdAt: '2026-01-01',
  description: `Threat in ${name}`,
  id,
  locationHtmlUrl: 'https://example.com/advisory',
  packageHtmlUrl: 'https://example.com/pkg',
  purl: `pkg:npm/${name}@1.0.0`,
  removedAt: null,
  threatType: 'mal',
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it.each([
  ['pkg:npm/%40demo/widget@1.2.3', 'npm:@demo/widget@1.2.3'],
  ['pkg:maven/org.example/widget@2?type=jar', 'maven:org.example/widget@2'],
  ['pkg:npm/widget', 'npm:widget'],
  ['pkg:npm/%ZZ@1', 'pkg:npm/%ZZ@1'],
])(
  'shows the package ID for %s without losing names or inventing versions',
  (purl, label) => {
    const [, , detailAt] = threatFeedTable([{ ...results[0]!, purl }])
    expect(detailAt(0).split('\n')[0]).toBe('Package:      ' + label)
  },
)

it('renders threat details inline and stays quiet on close', async () => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  for (const key of ['stdin', 'stdout'] as const) {
    const tty = Object.create(process[key], { isTTY: { value: true } })
    vi.spyOn(process, key, 'get').mockReturnValue(tty)
  }
  const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
  const result = { ok: true as const, data: { nextPage: '', results } }

  await outputThreatFeed(result, 'text')
  const details = table.mock.calls[0]![2](1)
  const exportDir = await mkdtemp(path.join(tmpdir(), 'socket-report-export-'))
  const csv = path.join(exportDir, 'report.csv')
  try {
    const [, , detailAt, save, dateAt] = table.mock.calls[0]!
    expect(dateAt!(0)).toBe(results[0]!.createdAt)
    expect(dateAt!(50)).toBe('')
    await expect(save(csv)).resolves.toBe(csv)
    expect(await readFile(csv, 'utf8')).toContain('second')
    expect(detailAt(50)).toBe('')
  } finally {
    await rm(exportDir, { recursive: true, force: true })
  }
  expect(details.split('\n')[0]).toBe('Package:      npm:second@1.0.0')
  expect(details).toContain('Threat URL:   https://example.com/advisory')
  expect(details).toContain('Description:  Threat in second')
  expect(log).not.toHaveBeenCalled()
})

it('prints every threat when SEA stdout is redirected', async () => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  vi.spyOn(process, 'stdout', 'get').mockReturnValue(
    Object.create(process.stdout, { isTTY: { value: false } }),
  )
  const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
  await outputThreatFeed({ ok: true, data: { nextPage: '', results } }, 'text')
  expect(log).toHaveBeenCalledOnce()
  expect(log.mock.calls[0]?.[0]).toMatch(
    /Threat in first\n\n[\s\S]+Threat in second$/u,
  )
})

it('shows the age of recent threats in hours and days', async () => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  vi.spyOn(process, 'stdout', 'get').mockReturnValue(
    Object.create(process.stdout, { isTTY: { value: false } }),
  )
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-03T02:00:00Z'))
  const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
  const recent = results.map((result, index) => ({
    ...result,
    createdAt: index === 0 ? '2026-01-03T00:00:00Z' : '2026-01-01T02:00:00Z',
  }))

  await outputThreatFeed(
    { ok: true, data: { nextPage: '', results: recent } },
    'text',
  )

  expect(log.mock.calls[0]?.[0]).toContain('Detected at:  2 hr. ago')
  expect(log.mock.calls[0]?.[0]).toContain('Detected at:  2 days ago')
})

it('reports an empty threat feed without opening a table', async () => {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
  await outputThreatFeed(
    { ok: true, data: { nextPage: '', results: [] } },
    'text',
  )
  expect(warn).toHaveBeenCalledWith('Did not receive any data to display.')
})

it('keeps structured API errors in JSON and sets the command exit code', async () => {
  const previousExitCode = process.exitCode
  const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
  try {
    await outputThreatFeed(
      { ok: false, code: 7, message: 'Unavailable' },
      'json',
    )
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      ok: false,
      message: 'Unavailable',
    })
    expect(process.exitCode).toBe(7)
  } finally {
    process.exitCode = previousExitCode
  }
})

it('reports a text API failure without rendering the threat feed', async () => {
  const previousExitCode = process.exitCode
  const fail = vi.spyOn(logger, 'fail').mockImplementation(() => {})
  try {
    await outputThreatFeed(
      { ok: false, message: 'Threat feed unavailable' },
      'text',
    )
    expect(fail).toHaveBeenCalledWith(
      expect.stringContaining('Threat feed unavailable'),
    )
    expect(process.exitCode).toBe(1)
  } finally {
    process.exitCode = previousExitCode
  }
})

it('updates the Blessed details pane and prints the selected threat on Enter', async () => {
  vi.stubEnv('SOCKET_SEA_BUILD', undefined)
  const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
  await outputThreatFeed({ ok: true, data: { nextPage: '', results } }, 'text')
  expect(blessed.updateDetails).toHaveBeenLastCalledWith(
    expect.stringContaining('Description:  Threat in first'),
  )
  blessed.table.rows.selected = 1
  const onSelect = blessed.table.rows.on.mock.calls[0]![1]
  onSelect()
  expect(blessed.updateDetails).toHaveBeenLastCalledWith(
    expect.stringContaining('Description:  Threat in second'),
  )
  const [, onEnter] = blessed.screen.key.mock.calls.find(([keys]) =>
    keys.includes('return'),
  )!
  onEnter()
  expect(blessed.screen.destroy).toHaveBeenCalledOnce()
  expect(log).toHaveBeenCalledWith(
    expect.stringMatching(/^Last selection:[\s\S]+Threat in second$/u),
  )
})

it('removes terminal controls from threat rows and details', () => {
  const control = '\x1b_example\x1b\\\x9fexample\x9c'
  const [, rows, detailAt] = threatFeedTable([
    {
      ...results[0]!,
      purl: 'example' + control,
      description: 'A threat' + control,
      threatType: 'test' + control,
      locationHtmlUrl: 'https://example.test' + control,
    },
  ])
  expect(rows[0]!.join(' ')).not.toContain('\x1b')
  expect(rows[0]!.join(' ')).not.toContain('\x9f')
  expect(detailAt(0)).not.toContain('\x1b')
  expect(detailAt(0)).not.toContain('\x9f')
  expect(detailAt(0)).toContain('A threat')
})
