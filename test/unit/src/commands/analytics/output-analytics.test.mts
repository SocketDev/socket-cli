import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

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
})
