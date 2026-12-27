import { beforeEach, describe, expect, it, vi } from 'vitest'

import { mapDiffScanToReport } from '../../../../../src/commands/scan/diff-report.mts'
import { createDiffScanSarif } from '../../../../../src/commands/scan/diff-sarif.mts'
import { fetchDiffScan } from '../../../../../src/commands/scan/fetch-diff-scan.mts'
import { fetchScanData } from '../../../../../src/commands/scan/fetch-report-data.mts'
import {
  handleDiffScan,
  handlePrDiffScan,
} from '../../../../../src/commands/scan/handle-diff-scan.mts'
import { writeSocketLegalArtifacts } from '../../../../../src/commands/scan/legal-artifacts.mts'
import { outputDiffScan } from '../../../../../src/commands/scan/output-diff-scan.mts'
import { setCiExitCodePolicy } from '../../../../../src/utils/ci-exit-code.mts'
import { logger } from '../../../../../src/utils/logger.mts'

vi.mock('../../../../../src/commands/scan/fetch-diff-scan.mts', () => ({
  fetchDiffScan: vi.fn(),
}))
vi.mock('../../../../../src/commands/scan/fetch-report-data.mts', () => ({
  fetchScanData: vi.fn(),
}))
vi.mock('../../../../../src/commands/scan/output-diff-scan.mts', () => ({
  outputDiffScan: vi.fn(),
}))

vi.mock('../../../../../src/commands/scan/legal-artifacts.mts', () => ({
  writeSocketLegalArtifacts: vi.fn(),
}))

const packageIdentity = {
  name: 'widget',
  namespace: '@example',
  type: 'npm',
  version: '2.0.0',
} as const

const makeDiffResult = (artifacts = {}) => ({
  ok: true as const,
  data: {
    diff_scan: {
      id: 'diff-id',
      before_full_scan: { id: 'before' },
      after_full_scan: { id: 'after' },
      html_url: null,
      artifacts: {
        added: [],
        updated: [],
        removed: [],
        replaced: [],
        unchanged: [],
        ...artifacts,
      },
    },
  },
})

const diffArgs = {
  id1: 'before',
  id2: 'after',
  orgSlug: 'team',
  outputKind: 'json',
} as const

const updated = { ...packageIdentity, id: 'updated', diffType: 'updated' }
const blocker = {
  key: 'persistent-finding',
  type: 'test-alert',
  action: 'error',
}

describe('handling diff scan results', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('preserves a failed strict diff lookup without hydrating alerts', async () => {
    const failed = { ok: false as const, message: 'Diff unavailable' }
    vi.mocked(fetchDiffScan).mockResolvedValueOnce(failed)
    await handlePrDiffScan({ ...diffArgs, strictBlocking: true })
    expect(fetchScanData).not.toHaveBeenCalled()
    expect(outputDiffScan).toHaveBeenCalledWith(failed, expect.anything())
  })

  it.each([false, true])(
    'retains known scan references after a failed or partial PR comparison (%s)',
    async partial => {
      const url = 'https://reports.example.org/head?q=2#view'
      const result = partial
        ? { ok: true, data: { incomplete: true, diff_scan: { id: 'compare' } } }
        : { ok: false, message: 'offline' }
      vi.mocked(fetchDiffScan).mockResolvedValueOnce(result as never)
      await handlePrDiffScan({
        ...diffArgs,
        headScanUrl: url,
      })
      const [data, options] = vi.mocked(outputDiffScan).mock.calls[0]!
      expect(
        mapDiffScanToReport(data, options.diffReportContext),
      ).toMatchObject({
        comparison_status: 'incomplete',
        decision: 'unknown',
        old_scan_id: 'before',
        new_scan_id: 'after',
        old_scan_url: null,
        new_scan_url: url,
        diff_scan_id: partial ? 'compare' : null,
      })
    },
  )

  it('retains the two requested IDs on failure without starting a head scan export', async () => {
    vi.mocked(fetchDiffScan).mockResolvedValueOnce({
      ok: false,
      message: 'offline',
    })
    await handleDiffScan({
      ...diffArgs,
      depth: 0,
      file: '',
      strictBlocking: false,
    })
    const [data, options] = vi.mocked(outputDiffScan).mock.calls[0]!
    expect(mapDiffScanToReport(data, options.diffReportContext)).toMatchObject({
      old_scan_id: 'before',
      new_scan_id: 'after',
      new_scan_url: null,
      head_scan_id: null,
      decision: 'unknown',
    })
  })

  it('forwards scan inputs and output settings', async () => {
    const result = {
      ok: true,
      data: {
        diff_scan: {
          id: 'diff-id',
          before_full_scan: { id: 'before' },
          after_full_scan: { id: 'after' },
          artifacts: {
            added: [],
            updated: [],
            removed: [],
            replaced: [],
            unchanged: [],
          },
          html_url: null,
        },
      },
    }
    vi.mocked(fetchDiffScan).mockResolvedValue(result as any)

    await handleDiffScan({
      depth: 4,
      file: 'report.md',
      id1: 'before',
      id2: 'after',
      orgSlug: 'team',
      outputKind: 'markdown' as any,
      strictBlocking: true,
    })

    expect(fetchDiffScan).toHaveBeenCalledWith({
      id1: 'before',
      id2: 'after',
      orgSlug: 'team',
    })
    expect(outputDiffScan).toHaveBeenCalledWith(result, {
      diffReportContext: { requested: { oldId: 'before', newId: 'after' } },
      depth: 4,
      file: 'report.md',
      outputKind: 'markdown',
      sarif: false,
      strictBlocking: true,
    })
  })

  it('reports legal export errors without losing the scan output', async () => {
    const result = {
      ok: true,
      data: {
        diff_scan: {
          id: 'diff',
          before_full_scan: { id: 'base' },
          after_full_scan: { id: 'head' },
          artifacts: {},
          html_url: null,
        },
      },
    }
    const previousCode = process.exitCode
    const fail = vi.spyOn(logger, 'fail')
    vi.mocked(fetchDiffScan).mockResolvedValueOnce(result as never)
    vi.mocked(writeSocketLegalArtifacts).mockRejectedValueOnce(
      new Error('permission denied'),
    )
    try {
      process.exitCode = 0
      await handleDiffScan({
        depth: 2,
        file: '-',
        id1: 'base',
        id2: 'head',
        orgSlug: 'team',
        outputKind: 'json',
        strictBlocking: false,
        licensesFile: 'licenses.json',
        fossa: true,
      })
      expect(outputDiffScan).toHaveBeenCalledWith(result, expect.anything())
      expect(writeSocketLegalArtifacts).toHaveBeenCalledWith(
        expect.anything(),
        'team',
        { licensesFile: 'licenses.json' },
        'fossa',
      )
      expect(fail).toHaveBeenCalledWith('permission denied')
      expect(process.exitCode).toBe(1)
    } finally {
      fail.mockRestore()
      process.exitCode = previousCode
    }
  })

  it.each([
    { code: 0, apiPolicy: undefined, expected: 1 },
    { code: 3, apiPolicy: undefined, expected: 3 },
    { code: 3, apiPolicy: 0, expected: 0 },
  ])(
    'keeps the diff failure status when export fails (code $code, API policy $apiPolicy)',
    async ({ apiPolicy, code, expected }) => {
      const actual = await vi.importActual<
        typeof import('../../../../../src/commands/scan/output-diff-scan.mts')
      >('../../../../../src/commands/scan/output-diff-scan.mts')
      vi.mocked(outputDiffScan).mockImplementationOnce(actual.outputDiffScan)
      vi.mocked(fetchDiffScan).mockResolvedValueOnce({
        ok: false,
        code,
        message: 'Diff unavailable',
      })
      vi.mocked(writeSocketLegalArtifacts).mockRejectedValueOnce(
        new Error('Disk full'),
      )
      const original = process.exitCode
      const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
      const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
      try {
        process.exitCode = 0
        if (apiPolicy !== undefined) {
          setCiExitCodePolicy({
            disableBlocking: false,
            exitCodeOnApiError: apiPolicy,
          })
        }
        await handleDiffScan({
          ...diffArgs,
          depth: 2,
          file: '-',
          strictBlocking: false,
          licensesFile: 'licenses.json',
        })
        expect(log).toHaveBeenCalledWith(
          expect.stringContaining('Diff unavailable'),
        )
        expect(fail).toHaveBeenCalledWith('Disk full')
        expect(process.exitCode).toBe(expected)
      } finally {
        setCiExitCodePolicy()
        log.mockRestore()
        fail.mockRestore()
        process.exitCode = original
      }
    },
  )

  it('calls the PR report callback only after a successful diff output', async () => {
    const result = {
      ok: true,
      data: {
        diff_scan: {
          id: 'diff-id',
          before_full_scan: { id: 'before' },
          after_full_scan: { id: 'after' },
          artifacts: {
            added: [],
            updated: [],
            removed: [],
            replaced: [],
            unchanged: [],
          },
          html_url: null,
        },
      },
    }
    const onDiffReport = vi.fn()
    vi.mocked(fetchDiffScan).mockResolvedValue(result as any)

    await handlePrDiffScan({
      id1: 'before',
      id2: 'after',
      onDiffReport,
      orgSlug: 'team',
      outputKind: 'json' as any,
    })

    expect(outputDiffScan).toHaveBeenCalledWith(result, {
      diffReportContext: {
        requested: { oldId: 'before', newId: 'after' },
        newScan: { id: 'after', url: null },
      },
      depth: 2,
      file: '',
      outputKind: 'json',
      strictBlocking: false,
    })
    expect(onDiffReport).toHaveBeenCalledWith(
      'diff-id',
      {
        blocking: false,
        incomplete: false,
        reportUrl: null,
      },
      {
        effectiveCommands: [],
        removedPackages: [],
        retainedPackages: [],
        downgradedPackages: [],
      },
      expect.any(Function),
    )

    vi.mocked(fetchDiffScan).mockResolvedValue({
      ok: false,
      message: 'not found',
    } as any)
    await handlePrDiffScan({
      id1: 'before',
      id2: 'after',
      onDiffReport,
      orgSlug: 'team',
      outputKind: 'json' as any,
    })
    expect(onDiffReport).toHaveBeenCalledOnce()
  })
  it('recovers current alerts across upgrades, replacements, and unchanged dependencies', async () => {
    const diffWarning = {
      key: 'new-finding',
      type: 'criticalCVE',
      action: 'warn',
      props: { cveId: 'CVE-2026-0042' },
    }
    vi.mocked(fetchDiffScan).mockResolvedValue(
      makeDiffResult({
        updated: [{ ...updated, alerts: [diffWarning] }],
        added: [
          { ...packageIdentity, id: 'replacement', name: 'second-widget' },
        ],
        replaced: [
          { ...packageIdentity, name: 'second-widget', version: '1.0.0' },
        ],
        unchanged: [
          { ...packageIdentity, id: 'stable', name: 'third-widget' },
          {
            ...packageIdentity,
            id: 'already-loaded',
            alerts: [
              { key: 'available-finding', type: 'test-alert', action: 'warn' },
            ],
          },
        ],
      }) as never,
    )
    vi.mocked(fetchScanData).mockResolvedValue({
      ok: true,
      data: {
        scan: [
          {
            ...packageIdentity,
            id: 'updated',
            alerts: [
              blocker,
              { ...diffWarning, key: 'full-finding', action: 'error' },
            ],
          },
          {
            ...packageIdentity,
            id: 'other-api-id',
            name: 'second-widget',
            namespace: '/@example/',
            alerts: [{ ...blocker, key: 'replacement-finding' }],
          },
          {
            ...packageIdentity,
            id: 'stable',
            name: 'third-widget',
            alerts: [{ ...blocker, key: 'stable-finding' }],
          },
        ],
      },
    } as never)

    const onDiffReport = vi.fn()
    await handlePrDiffScan({ ...diffArgs, onDiffReport, strictBlocking: true })

    expect(fetchScanData).toHaveBeenCalledExactlyOnceWith('team', 'after')
    expect(onDiffReport).toHaveBeenCalledWith(
      'diff-id',
      {
        blocking: true,
        incomplete: false,
        reportUrl: null,
      },
      expect.any(Object),
      expect.any(Function),
    )
    const [result] = vi.mocked(outputDiffScan).mock.calls[0]!
    const report = mapDiffScanToReport(result, { strictBlocking: true })
    expect(report).toMatchObject({ decision: 'fail', scan_failed: true })
    expect(
      report.new_alerts.find(alert => alert.key === 'new-finding')?.action,
    ).toBe('error')
    expect(report.new_alerts.some(alert => alert.key === 'full-finding')).toBe(
      false,
    )
    expect(report.unchanged_alerts.map(alert => alert.key).sort()).toEqual([
      'available-finding',
      'persistent-finding',
      'replacement-finding',
      'stable-finding',
    ])
    expect(result.ok).toBe(true)
    if (result.ok) {
      const sarif = createDiffScanSarif(result.data.diff_scan, true)
      expect(
        sarif.runs[0]?.results.map(row => row.properties?.alertKey),
      ).toEqual(
        expect.arrayContaining([
          'persistent-finding',
          'replacement-finding',
          'stable-finding',
        ]),
      )
    }
  })

  it('applies authorized PR ignores after hydrating persistent blockers', async () => {
    vi.mocked(fetchDiffScan).mockResolvedValue(
      makeDiffResult({ updated: [updated] }) as never,
    )
    vi.mocked(fetchScanData).mockResolvedValue({
      ok: true,
      data: { scan: [{ ...updated, alerts: [blocker] }] },
    } as never)

    const onDiffReport = vi.fn()
    await handlePrDiffScan({
      ...diffArgs,
      strictBlocking: true,
      onDiffReport,
      ignoreCommands: [
        {
          commentId: 1,
          author: 'example-user',
          ignoreAll: false,
          packageName: 'npm/@example/widget',
          version: '2.0.0',
        },
      ],
    })

    expect(onDiffReport).toHaveBeenCalledWith(
      'diff-id',
      {
        blocking: false,
        incomplete: false,
        reportUrl: null,
      },
      expect.any(Object),
      expect.any(Function),
    )
    expect(onDiffReport.mock.calls[0]![3]()).toMatchObject({
      decision: 'pass',
      new_alerts: [],
    })
  })

  it('skips full-scan lookup for newly added packages and non-strict comparisons', async () => {
    vi.mocked(fetchDiffScan)
      .mockResolvedValueOnce(
        makeDiffResult({ added: [{ ...packageIdentity, id: 'new' }] }) as never,
      )
      .mockResolvedValueOnce(makeDiffResult({ updated: [updated] }) as never)

    await handleDiffScan({
      ...diffArgs,
      depth: 2,
      file: '',
      strictBlocking: true,
    })
    await handleDiffScan({
      ...diffArgs,
      depth: 2,
      file: '',
      strictBlocking: false,
    })

    expect(fetchScanData).not.toHaveBeenCalled()
  })

  it.each([
    { ok: true, data: { scan: [] } },
    { ok: false, message: 'Full scan unavailable' },
  ] as const)(
    'reports incomplete strict comparisons when current alerts cannot be loaded',
    async head => {
      vi.mocked(fetchDiffScan).mockResolvedValue(
        makeDiffResult({
          updated: [{ ...updated, alerts: [blocker] }],
        }) as never,
      )
      vi.mocked(fetchScanData).mockResolvedValue(head as never)

      const onDiffReport = vi.fn()
      await handlePrDiffScan({
        ...diffArgs,
        onDiffReport,
        strictBlocking: true,
      })

      const [result] = vi.mocked(outputDiffScan).mock.calls[0]!
      expect(result).toMatchObject({
        ok: true,
        data: {
          diff_scan: {
            incomplete: true,
            artifacts: { updated: [{ alerts: [blocker] }] },
          },
        },
      })
      expect(mapDiffScanToReport(result)).toMatchObject({
        comparison_status: 'incomplete',
        decision: 'unknown',
      })
      expect(onDiffReport).toHaveBeenCalledWith(
        'diff-id',
        {
          blocking: false,
          incomplete: true,
          reportUrl: null,
        },
        expect.any(Object),
        expect.any(Function),
      )
    },
  )
})
