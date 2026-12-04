/**
 * Regression tests for outputScanReach facts-file resolution.
 *
 * Test Coverage:
 * - Per-vulnerability reachability errors must be read from the facts
 *   file Coana actually wrote at `<cwd>/.socket.facts.json`, not from a
 *   relative path resolved against `process.cwd()`, so `--cwd <dir>` runs
 *   surface their errors instead of silently reporting none.
 *
 * Related Files:
 * - output-scan-reach.mts (implementation)
 * - utils/coana.mts (extractReachabilityErrors — exercised for real)
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { outputScanReach } from '../../../../../src/commands/scan/output-scan-reach.mts'
import { failMsgWithBadge } from '../../../../../src/utils/fail-msg-with-badge.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { serializeResultJson } from '../../../../../src/utils/serialize-result-json.mts'

import type { ReachabilityAnalysisResult } from '../../../../../src/commands/scan/perform-reachability-analysis.mts'
import type { CResult } from '../../../../../src/types.mts'

vi.mock('../../../../../src/constants.mts', () => ({
  default: {
    DOT_SOCKET_DOT_FACTS_JSON: '.socket.facts.json',
  },
}))
vi.mock('../../../../../src/utils/fail-msg-with-badge.mts', () => ({
  failMsgWithBadge: vi.fn((message: string) => `failed: ${message}`),
}))
vi.mock('../../../../../src/utils/serialize-result-json.mts', () => ({
  serializeResultJson: vi.fn(() => '{"ok":false}\n'),
}))

const errorComponentsBody = {
  components: [
    {
      name: 'lodash',
      version: '4.17.21',
      reachability: [
        {
          ghsa_id: 'GHSA-aaaa-bbbb-cccc',
          reachability: [
            {
              type: 'error',
              subprojectPath: '.',
              workspacePath: 'packages/web',
            },
          ],
        },
      ],
    },
  ],
}

describe('outputScanReach facts-file resolution', () => {
  let scanCwd: string
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    scanCwd = mkdtempSync(path.join(tmpdir(), 'socket-rea495-out-'))
    // Silence the rest of the text output; only assert on warnings.
    vi.spyOn(logger, 'log').mockImplementation(() => logger)
    vi.spyOn(logger, 'fail').mockImplementation(() => logger)
    vi.spyOn(logger, 'info').mockImplementation(() => logger)
    vi.spyOn(logger, 'success').mockImplementation(() => logger)
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
  })

  afterEach(() => {
    rmSync(scanCwd, { force: true, recursive: true })
    vi.restoreAllMocks()
  })

  it('reads reachability errors from the facts file under the scan cwd, not process.cwd()', async () => {
    writeFileSync(
      path.join(scanCwd, '.socket.facts.json'),
      JSON.stringify(errorComponentsBody),
    )

    expect(scanCwd).not.toBe(process.cwd())

    const result: CResult<ReachabilityAnalysisResult> = {
      ok: true,
      data: {
        reachabilityReport: '.socket.facts.json',
        tier1ReachabilityScanId: undefined,
      },
    }

    await outputScanReach(result, {
      cwd: scanCwd,
      outputKind: 'text',
      outputPath: '',
    })

    // The summary warning plus one per-vulnerability warning are emitted.
    expect(warnSpy).toHaveBeenCalled()
    const warned = warnSpy.mock.calls.map(c => String(c[0])).join('\n')
    expect(warned).toContain('GHSA-aaaa-bbbb-cccc')
    expect(warned).toContain('lodash@4.17.21')
    // The workspace, not the `.` build root Coana reports as subprojectPath.
    expect(warned).toContain('packages/web')
  })

  it('serializes JSON results without reading a facts file', async () => {
    const result = { ok: false, message: 'invalid scan' } as const
    await outputScanReach(result, {
      cwd: scanCwd,
      outputKind: 'json',
      outputPath: '',
    })

    expect(serializeResultJson).toHaveBeenCalledWith(result)
    expect(logger.log).toHaveBeenCalledWith('{"ok":false}\n')
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('sets the API failure code and prints a concise failure message', async () => {
    const exitCode = process.exitCode
    await outputScanReach(
      { ok: false, message: 'analysis failed', cause: 'service unavailable' },
      { cwd: scanCwd, outputKind: 'text', outputPath: '' },
    )

    expect(process.exitCode).toBe(1)
    expect(failMsgWithBadge).toHaveBeenCalledWith(
      'analysis failed',
      'service unavailable',
    )
    expect(logger.fail).toHaveBeenCalledWith('failed: analysis failed')
    process.exitCode = exitCode
  })
})
