import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const nativeDashboard = vi.hoisted(() =>
  vi.fn<
    typeof import('../../../../../src/sea/opentui.mts')['showAnalyticsDashboard']
  >(),
)
vi.mock('../../../../../src/sea/native-ui.mts', () => ({
  withNativeUi: (
    use: (ui: { showAnalyticsDashboard: typeof nativeDashboard }) => unknown,
  ) => use({ showAnalyticsDashboard: nativeDashboard }),
}))

const {
  chart: chartMock,
  grid: gridMock,
  require: requireMock,
  screen: screenMock,
} = vi.hoisted(() => {
  const chart = { setData: vi.fn() }
  const grid = { set: vi.fn(() => chart) }
  const screen = {
    append: vi.fn(),
    key: vi.fn(),
    render: vi.fn(),
  }
  const screenConstructor = vi.fn(function ScreenWidget() {
    return screen
  })
  const gridConstructor = vi.fn(function GridWidget() {
    return grid
  })
  const lineChartConstructor = vi.fn(function LineChartWidget() {})
  const barChartConstructor = vi.fn(function BarChartWidget() {})
  const require = vi.fn((specifier: string) => {
    if (specifier === 'blessed/lib/widgets/screen.js') {
      return screenConstructor
    }
    if (specifier === 'blessed-contrib/lib/layout/grid.js') {
      return gridConstructor
    }
    if (specifier === 'blessed-contrib/lib/widget/charts/line.js') {
      return lineChartConstructor
    }
    return barChartConstructor
  })
  return { chart, grid, require, screen }
})

vi.mock('node:module', async importOriginal => {
  const actual = await importOriginal<typeof import('node:module')>()
  return { ...actual, createRequire: () => requireMock }
})

import FIXTURE from '../../../../../src/commands/analytics/analytics-fixture.json' with {
  type: 'json',
}
import { handleAnalytics } from '../../../../../src/commands/analytics/handle-analytics.mts'
import {
  formatDataOrg,
  formatDataRepo,
  outputAnalytics,
  renderMarkdown,
} from '../../../../../src/commands/analytics/output-analytics.mts'
import { logger } from '../../../../../src/utils/logger.mts'

describe('output-analytics', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.exitCode = originalExitCode
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('reports an error when repository analytics has no target', async () => {
    const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
    try {
      await handleAnalytics({
        filepath: '',
        outputKind: 'json',
        repo: '',
        scope: 'repo',
        time: 7,
      })
      expect(process.exitCode).toBe(1)
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('Missing repository name in command'),
      )
    } finally {
      log.mockRestore()
    }
  })

  it('serializes API failures as JSON and sets their exit code', async () => {
    const log = vi.spyOn(logger, 'log').mockImplementation(() => undefined)
    const fail = vi.spyOn(logger, 'fail').mockImplementation(() => undefined)

    await outputAnalytics(
      {
        ok: false,
        code: 4,
        message: 'Unavailable',
        cause: 'Retry later',
      } as never,
      { filepath: '', outputKind: 'json', repo: '', scope: 'org', time: 7 },
    )

    expect(process.exitCode).toBe(4)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"ok": false'))
    expect(fail).not.toHaveBeenCalled()
  })

  it('prints analytics JSON to stdout when no output file is supplied', async () => {
    const log = vi.spyOn(logger, 'log').mockImplementation(() => undefined)
    const result = { ok: true as const, data: structuredClone(FIXTURE) }
    await outputAnalytics(result, {
      filepath: '',
      outputKind: 'json',
      repo: 'owner/repo',
      scope: 'repo',
      time: 7,
    })
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual(result)
  })

  it('reports an API failure as text and preserves the error status', async () => {
    const fail = vi.spyOn(logger, 'fail').mockImplementation(() => undefined)
    await outputAnalytics(
      {
        ok: false,
        code: 7,
        message: 'Analytics unavailable',
        cause: 'Try again',
      },
      { filepath: '', outputKind: 'text', repo: '', scope: 'org', time: 7 },
    )
    expect(process.exitCode).toBe(7)
    expect(fail).toHaveBeenCalledWith(
      expect.stringContaining('Analytics unavailable'),
    )
  })

  it('renders successful JSON to a file and reports a write failure', async () => {
    const directory = await fs.mkdtemp(path.join(tmpdir(), 'analytics-output-'))
    const log = vi.spyOn(logger, 'log').mockImplementation(() => undefined)
    const success = vi
      .spyOn(logger, 'success')
      .mockImplementation(() => undefined)
    try {
      const filepath = path.join(directory, 'analytics.json')
      await outputAnalytics(
        { ok: true, data: JSON.parse(JSON.stringify(FIXTURE)) } as never,
        { filepath, outputKind: 'json', repo: '', scope: 'org', time: 7 },
      )
      expect(JSON.parse(await fs.readFile(filepath, 'utf8'))).toMatchObject({
        ok: true,
      })
      expect(success).toHaveBeenCalledOnce()

      await outputAnalytics(
        { ok: true, data: JSON.parse(JSON.stringify(FIXTURE)) } as never,
        {
          filepath: path.join(directory, 'missing', 'analytics.json'),
          outputKind: 'json',
          repo: '',
          scope: 'org',
          time: 7,
        },
      )
      expect(process.exitCode).toBe(1)
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('File Write Failure'),
      )
    } finally {
      await fs.rm(directory, { force: true, recursive: true })
    }
  })

  it('writes a Markdown report for the selected repo or org scope', async () => {
    const log = vi.spyOn(logger, 'log').mockImplementation(() => undefined)

    await outputAnalytics(
      { ok: true, data: JSON.parse(JSON.stringify(FIXTURE)) } as never,
      {
        filepath: '',
        outputKind: 'markdown',
        repo: 'owner/repo',
        scope: 'repo',
        time: 30,
      },
    )
    expect(log.mock.calls[0]?.[0]).toContain('owner/repo repo')

    await outputAnalytics(
      { ok: true, data: JSON.parse(JSON.stringify(FIXTURE)) } as never,
      {
        filepath: '',
        outputKind: 'markdown',
        repo: '',
        scope: 'org',
        time: 30,
      },
    )
    expect(log.mock.calls[1]?.[0]).toContain('for the org')
  })

  it('renders interactive charts and registers the terminal quit keys', async () => {
    gridMock.set.mockClear()
    screenMock.append.mockClear()
    screenMock.key.mockClear()
    screenMock.render.mockClear()

    await outputAnalytics(
      { ok: true, data: JSON.parse(JSON.stringify(FIXTURE)) } as never,
      {
        filepath: '',
        outputKind: 'table' as never,
        repo: '',
        scope: 'repo',
        time: 7,
      },
    )

    expect(gridMock.set).toHaveBeenCalledTimes(9)
    expect(chartMock.setData).toHaveBeenCalledTimes(9)
    expect(screenMock.append).toHaveBeenCalledTimes(9)
    expect(screenMock.render).toHaveBeenCalledOnce()
    expect(screenMock.key.mock.calls[0]?.[0]).toEqual(['escape', 'q', 'C-c'])
  })
  describe('format data', () => {
    it('skips extra fields that are not alert counts', () => {
      const data = FIXTURE.map(entry => ({
        ...entry,
        top_five_alert_types: {
          ...entry.top_five_alert_types,
          extra: { source: 'api' },
        },
      }))
      expect(formatDataRepo(data)).toEqual(formatDataRepo(FIXTURE))
      expect(formatDataOrg(data)).toEqual(formatDataOrg(FIXTURE))
    })

    it('counts alert names that match inherited object keys', () => {
      const data = [5, 2].map(count => ({
        ...FIXTURE[0]!,
        top_five_alert_types: { ['__proto__']: count, constructor: count },
      }))
      expect(formatDataRepo(data).top_five_alert_types).toEqual({
        ['__proto__']: 5,
        constructor: 5,
      })
      expect(formatDataOrg(data).top_five_alert_types).toEqual({
        ['__proto__']: 7,
        constructor: 7,
      })
    })

    it('keeps local dates on npm charts', () => {
      vi.stubEnv('SOCKET_SEA_BUILD', 'false')
      // Use local time without changing the time zone of later tests on Windows.
      const created_at = new Date(2025, 11, 31, 23, 59, 59).toISOString()
      const data = [{ ...FIXTURE[0]!, created_at }]
      expect(Object.keys(formatDataRepo(data).total_high_alerts)).toEqual([
        'Dec 31',
      ])
    })

    it('adds alert counts from multiple repositories on the same day', () => {
      const entry = { ...FIXTURE[0]!, created_at: '2026-04-19T12:00:00' }
      const result = formatDataOrg([
        { ...entry, total_high_alerts: 4 },
        { ...entry, total_high_alerts: 6 },
      ])
      expect(result.total_high_alerts).toEqual({ 'Apr 19': 10 })
    })

    it('ranks the five highest alert counts and preserves tie order', () => {
      const data = [
        {
          ...FIXTURE[0]!,
          top_five_alert_types: {
            first: 5,
            second: 5,
            third: 3,
            fourth: 3,
            dropped: 3,
            lowest: 1,
            highest: 6,
          },
        },
      ]
      const expected = ['highest', 'first', 'second', 'third', 'fourth']
      expect(Object.keys(formatDataRepo(data).top_five_alert_types)).toEqual(
        expected,
      )
      expect(Object.keys(formatDataOrg(data).top_five_alert_types)).toEqual(
        expected,
      )
    })

    it('should formatDataRepo', () => {
      const str = formatDataRepo(JSON.parse(JSON.stringify(FIXTURE)))

      expect(str).toMatchInlineSnapshot(`
        {
          "top_five_alert_types": {
            "dynamicRequire": 71,
            "envVars": 636,
            "filesystemAccess": 129,
            "networkAccess": 109,
            "unmaintained": 133,
          },
          "total_critical_added": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_critical_alerts": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_critical_prevented": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_high_added": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_high_alerts": {
            "Apr 19": 13,
            "Apr 20": 13,
            "Apr 21": 13,
            "Apr 22": 10,
          },
          "total_high_prevented": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_low_added": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_low_alerts": {
            "Apr 19": 1054,
            "Apr 20": 1060,
            "Apr 21": 1066,
            "Apr 22": 1059,
          },
          "total_low_prevented": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_medium_added": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_medium_alerts": {
            "Apr 19": 206,
            "Apr 20": 207,
            "Apr 21": 209,
            "Apr 22": 206,
          },
          "total_medium_prevented": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
        }
      `)
    })

    it('should formatDataOrg', () => {
      const str = formatDataOrg(JSON.parse(JSON.stringify(FIXTURE)))

      expect(str).toMatchInlineSnapshot(`
        {
          "top_five_alert_types": {
            "dynamicRequire": 274,
            "envVars": 2533,
            "filesystemAccess": 514,
            "networkAccess": 434,
            "unmaintained": 532,
          },
          "total_critical_added": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_critical_alerts": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_critical_prevented": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_high_added": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_high_alerts": {
            "Apr 19": 13,
            "Apr 20": 13,
            "Apr 21": 13,
            "Apr 22": 10,
          },
          "total_high_prevented": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_low_added": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_low_alerts": {
            "Apr 19": 1054,
            "Apr 20": 1060,
            "Apr 21": 1066,
            "Apr 22": 1059,
          },
          "total_low_prevented": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_medium_added": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
          "total_medium_alerts": {
            "Apr 19": 206,
            "Apr 20": 207,
            "Apr 21": 209,
            "Apr 22": 206,
          },
          "total_medium_prevented": {
            "Apr 19": 0,
            "Apr 20": 0,
            "Apr 21": 0,
            "Apr 22": 0,
          },
        }
      `)
    })
  })

  describe('format markdown', () => {
    it('should renderMarkdown for repo', () => {
      const fdata = formatDataRepo(JSON.parse(JSON.stringify(FIXTURE)))
      const serialized = renderMarkdown(fdata, 7, 'fake_repo')

      expect(serialized).toMatchInlineSnapshot(`
        "# Socket Alert Analytics

        These are the Socket.dev analytics for the fake_repo repo of the past 7 days

        ## Total critical alerts

        | Date   | Counts |
        | ------ | ------ |
        | Apr 19 |      0 |
        | Apr 21 |      0 |
        | Apr 20 |      0 |
        | Apr 22 |      0 |
        | ------ | ------ |

        ## Total high alerts

        | Date   | Counts |
        | ------ | ------ |
        | Apr 19 |     13 |
        | Apr 21 |     13 |
        | Apr 20 |     13 |
        | Apr 22 |     10 |
        | ------ | ------ |

        ## Total critical alerts added to the main branch

        | Date   | Counts |
        | ------ | ------ |
        | Apr 19 |      0 |
        | Apr 21 |      0 |
        | Apr 20 |      0 |
        | Apr 22 |      0 |
        | ------ | ------ |

        ## Total high alerts added to the main branch

        | Date   | Counts |
        | ------ | ------ |
        | Apr 19 |      0 |
        | Apr 21 |      0 |
        | Apr 20 |      0 |
        | Apr 22 |      0 |
        | ------ | ------ |

        ## Total critical alerts prevented from the main branch

        | Date   | Counts |
        | ------ | ------ |
        | Apr 19 |      0 |
        | Apr 21 |      0 |
        | Apr 20 |      0 |
        | Apr 22 |      0 |
        | ------ | ------ |

        ## Total high alerts prevented from the main branch

        | Date   | Counts |
        | ------ | ------ |
        | Apr 19 |      0 |
        | Apr 21 |      0 |
        | Apr 20 |      0 |
        | Apr 22 |      0 |
        | ------ | ------ |

        ## Total medium alerts prevented from the main branch

        | Date   | Counts |
        | ------ | ------ |
        | Apr 19 |      0 |
        | Apr 21 |      0 |
        | Apr 20 |      0 |
        | Apr 22 |      0 |
        | ------ | ------ |

        ## Total low alerts prevented from the main branch

        | Date   | Counts |
        | ------ | ------ |
        | Apr 19 |      0 |
        | Apr 21 |      0 |
        | Apr 20 |      0 |
        | Apr 22 |      0 |
        | ------ | ------ |

        ## Top 5 alert types

        | Name             | Counts |
        | ---------------- | ------ |
        | envVars          |    636 |
        | unmaintained     |    133 |
        | filesystemAccess |    129 |
        | networkAccess    |    109 |
        | dynamicRequire   |     71 |
        | ---------------- | ------ |
        "
      `)
    })
  })

  it('writes the Markdown report to the requested file instead of stdout', async () => {
    const directory = await fs.mkdtemp(
      path.join(tmpdir(), 'analytics-markdown-'),
    )
    onTestFinished(() => fs.rm(directory, { force: true, recursive: true }))
    const filepath = path.join(directory, 'report.md')
    const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
    const success = vi.spyOn(logger, 'success').mockImplementation(() => {})
    await outputAnalytics(
      { ok: true, data: structuredClone(FIXTURE) } as never,
      {
        filepath,
        outputKind: 'markdown',
        repo: 'owner/repo',
        scope: 'repo',
        time: 7,
      },
    )
    expect(await fs.readFile(filepath, 'utf8')).toContain(
      '# Socket Alert Analytics',
    )
    expect(success).toHaveBeenCalledWith(expect.stringContaining('report.md'))
    expect(log).not.toHaveBeenCalled()
  })

  it('reports the filesystem error when the Markdown destination is missing', async () => {
    const directory = await fs.mkdtemp(
      path.join(tmpdir(), 'analytics-markdown-'),
    )
    onTestFinished(() => fs.rm(directory, { force: true, recursive: true }))
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {})
    await outputAnalytics(
      { ok: true, data: structuredClone(FIXTURE) } as never,
      {
        filepath: path.join(directory, 'missing', 'report.md'),
        outputKind: 'markdown',
        repo: 'owner/repo',
        scope: 'repo',
        time: 7,
      },
    )
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'ENOENT' }),
    )
  })

  it('sends chart series and ranked alert counts to the native dashboard', async () => {
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    for (const stream of ['stdin', 'stdout'] as const) {
      vi.spyOn(process, stream, 'get').mockReturnValue(
        Object.create(process[stream], { isTTY: { value: true } }),
      )
    }
    await outputAnalytics(
      { ok: true, data: structuredClone(FIXTURE) } as never,
      {
        filepath: '',
        outputKind: 'text',
        repo: 'owner/repo',
        scope: 'repo',
        time: 7,
      },
    )
    expect(nativeDashboard).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          title: 'High',
          values: expect.objectContaining({ 'Apr 22': 10 }),
        }),
        expect.objectContaining({
          title: 'Critical',
          heading: 'Added to main branch',
        }),
        expect.objectContaining({
          title: 'Critical',
          heading: 'Blocked on main branch',
        }),
      ]),
      expect.objectContaining({ envVars: 636 }),
      expect.any(Function),
    )
  })

  it.each(['org', 'repo'])(
    'uses the same UTC days for %s charts and CSV at the year boundary',
    async scope => {
      vi.stubEnv('SOCKET_SEA_BUILD', 'true')
      for (const stream of ['stdin', 'stdout'] as const) {
        vi.spyOn(process, stream, 'get').mockReturnValue(
          Object.create(process[stream], { isTTY: { value: true } }),
        )
      }
      const data = [
        {
          ...FIXTURE[0]!,
          created_at: '2025-12-31T23:59:59Z',
          total_critical_alerts: 3,
        },
        {
          ...FIXTURE[0]!,
          created_at: '2026-01-01T00:00:00Z',
          total_critical_alerts: 5,
        },
        {
          ...FIXTURE[0]!,
          created_at: '2025-12-31T20:00:00-05:00',
          total_critical_alerts: 7,
        },
      ]
      await outputAnalytics(
        { ok: true, data },
        { filepath: '', outputKind: 'text', repo: '', scope, time: 7 },
      )

      const [sections, , save] = nativeDashboard.mock.calls.at(-1)!
      const janCount = scope === 'org' ? 12 : 7
      expect(sections[0]?.values).toEqual({ 'Dec 31': 3, 'Jan 1': janCount })

      const directory = await fs.mkdtemp(path.join(tmpdir(), 'analytics-csv-'))
      onTestFinished(() => fs.rm(directory, { force: true, recursive: true }))
      const file = await save(path.join(directory, 'report.csv'))
      const csv = await fs.readFile(file, 'utf8')
      expect(csv).toContain('"2025-12-31","total_critical_alerts",3')
      expect(csv).toContain(`"2026-01-01","total_critical_alerts",${janCount}`)
    },
  )

  it('prints a Markdown report when native analytics is piped', async () => {
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    vi.spyOn(process, 'stdout', 'get').mockReturnValue(
      Object.create(process.stdout, { isTTY: { value: false } }),
    )
    const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
    await outputAnalytics(
      { ok: true, data: structuredClone(FIXTURE) } as never,
      {
        filepath: '',
        outputKind: 'text',
        repo: 'owner/repo',
        scope: 'repo',
        time: 7,
      },
    )
    expect(log).toHaveBeenCalledWith(expect.stringContaining('owner/repo repo'))
  })
})
