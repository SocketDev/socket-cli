/**
 * Unit tests for the create-scan output layer.
 *
 * Test Coverage:
 * - outputCreateNewScan: the `reachabilityFallback` marker in the JSON and
 *   markdown payloads, and its absence on a full reachability run.
 *
 * Related Files:
 * - commands/scan/output-create-new-scan.mts (implementation)
 */

import open from 'open'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { outputCreateNewScan } from '../../../../../src/commands/scan/output-create-new-scan.mts'
import { setCiExitCode } from '../../../../../src/utils/ci-exit-code.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { confirm } from '../../../../../src/utils/prompts.mts'

import type { FullScanResult } from '@socketsecurity/sdk'

const SCAN_DATA = {
  html_report_url: 'https://socket.dev/report',
  id: 'scan-id',
} as unknown as FullScanResult['data']

const FALLBACK = {
  cause: 'upstream gateway disconnected',
  message: 'Failed to fetch artifacts from Socket API',
}

vi.mock('open', () => ({ default: vi.fn() }))
vi.mock('../../../../../src/utils/prompts.mts', () => ({ confirm: vi.fn() }))
vi.mock('../../../../../src/utils/ci-exit-code.mts', () => ({
  setCiExitCode: vi.fn(),
}))
vi.mock('../../../../../src/utils/fail-msg-with-badge.mts', () => ({
  failMsgWithBadge: vi.fn((message: string, cause?: string) =>
    cause ? `${message}: ${cause}` : message,
  ),
}))
vi.mock('../../../../../src/utils/logger.mts', async importOriginal => {
  await importOriginal<typeof import('../../../../../src/utils/logger.mts')>()
  return {
    logger: {
      fail: vi.fn(),
      log: vi.fn(),
      success: vi.fn(),
    },
  }
})

describe('outputCreateNewScan reachability fallback', () => {
  let logged: string[]
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    logged = []
    logSpy = vi
      .spyOn(logger, 'log')
      .mockImplementation((...args: unknown[]) => {
        logged.push(String(args[0] ?? ''))
        return logger
      })
  })

  afterEach(() => {
    logSpy.mockRestore()
  })

  it.each([
    [
      { ok: true, data: { ...SCAN_DATA, id: '' } },
      'Scan comparison could not be completed',
    ],
    [{ ok: false, message: 'scan rejected' }, 'scan rejected'],
  ] as const)(
    'explains an unavailable comparison for %j',
    async (result, message) => {
      await outputCreateNewScan(result, {
        outputKind: 'json',
        fullScanArtifacts: false,
        diffReportContext: { repo: 'socket-cli' },
      })
      expect(JSON.parse(logged.join(''))).toMatchObject({
        repo: 'socket-cli',
        comparison_status: 'incomplete',
        decision: 'unknown',
        error: { message },
      })
    },
  )

  it.each([
    ['json', true, true],
    ['json', false, true],
    ['text', false, false],
    ['markdown', false, true],
    ['text', false, true],
  ] as const)(
    'resumes active progress after %s output (comparison=%s, success=%s)',
    async (outputKind, comparison, ok) => {
      const spinner = { isSpinning: true, stop: vi.fn(), start: vi.fn() }
      await outputCreateNewScan(
        ok
          ? { ok, data: { ...SCAN_DATA, id: '' } }
          : { ok, message: 'upload failed' },
        {
          outputKind,
          ...(comparison
            ? { fullScanArtifacts: false, diffReportContext: {} }
            : {}),
          spinner: spinner as never,
        },
      )
      expect(spinner.stop).toHaveBeenCalledOnce()
      expect(spinner.start).toHaveBeenCalledOnce()
      if (outputKind === 'markdown') {
        expect(logged.join(' ')).toContain('server did not return a Scan ID')
      }
    },
  )

  it('marks the JSON payload when the scan fell back to a regular scan', async () => {
    await outputCreateNewScan(
      { data: SCAN_DATA, ok: true },
      { outputKind: 'json', reachabilityFallback: FALLBACK },
    )

    expect(JSON.parse(logged.join(''))).toEqual({
      data: { html_report_url: 'https://socket.dev/report', id: 'scan-id' },
      ok: true,
      reachabilityFallback: FALLBACK,
    })
  })

  it('leaves the JSON payload unmarked on a full reachability run', async () => {
    await outputCreateNewScan(
      { data: SCAN_DATA, ok: true },
      { outputKind: 'json' },
    )

    expect(JSON.parse(logged.join(''))).not.toHaveProperty(
      'reachabilityFallback',
    )
  })

  it('notes the fallback in the markdown report', async () => {
    await outputCreateNewScan(
      { data: SCAN_DATA, ok: true },
      { outputKind: 'markdown', reachabilityFallback: FALLBACK },
    )

    expect(logged.join('\n')).toContain(
      'Reachability analysis failed (Failed to fetch artifacts from Socket API); this Scan holds regular SCA results only.',
    )
  })

  it('reports API failures and sets the requested CI failure code', async () => {
    await outputCreateNewScan(
      { ok: false, message: 'scan failed', cause: 'offline', code: 503 },
      { failureKind: 'api' },
    )

    expect(setCiExitCode).toHaveBeenCalledWith('api', 503)
    expect(logger.fail).toHaveBeenCalledWith('scan failed: offline')
  })

  it('stops before printing success when the scan ID is missing', async () => {
    await outputCreateNewScan(
      { ok: true, data: { id: '', html_report_url: '' } as any },
      { outputKind: 'text' },
    )

    expect(logger.fail).toHaveBeenCalledWith(
      'Did not receive a scan ID from the API.',
    )
    expect(setCiExitCode).toHaveBeenCalledWith('api')
    expect(logger.success).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it.each([
    '',
    'file:///tmp/test',
    'https://user@example.com/',
    'https://example.org/\u001b[31m',
  ])('omits an unusable report URL %s', async html_report_url => {
    vi.mocked(confirm).mockClear()
    const result = {
      ok: true,
      data: { ...SCAN_DATA, html_report_url },
    } as const
    await outputCreateNewScan(result, { interactive: true })
    await outputCreateNewScan(result, { outputKind: 'markdown' })
    expect(confirm).not.toHaveBeenCalled()
    expect(logged.join(' ')).toContain(
      'A new Scan was created with ID: scan-id',
    )
  })

  it('opens a report only after interactive confirmation', async () => {
    vi.mocked(confirm).mockResolvedValue(true)
    await outputCreateNewScan(
      { ok: true, data: SCAN_DATA },
      { interactive: true },
    )
    expect(confirm).toHaveBeenCalledWith(
      {
        message: 'Would you like to open it in your browser?',
        default: false,
      },
      expect.any(Object),
    )
    expect(open).toHaveBeenCalledWith('https://socket.dev/report')

    vi.mocked(confirm).mockResolvedValue(false)
    vi.mocked(open).mockClear()
    await outputCreateNewScan(
      { ok: true, data: SCAN_DATA },
      { interactive: true },
    )
    expect(open).not.toHaveBeenCalled()
  })
})
