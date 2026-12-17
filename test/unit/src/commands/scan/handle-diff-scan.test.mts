import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchDiffScan } from '../../../../../src/commands/scan/fetch-diff-scan.mts'
import {
  handleDiffScan,
  handlePrDiffScan,
} from '../../../../../src/commands/scan/handle-diff-scan.mts'
import { writeSocketLegalArtifacts } from '../../../../../src/commands/scan/legal-artifacts.mts'
import { outputDiffScan } from '../../../../../src/commands/scan/output-diff-scan.mts'
import { logger } from '../../../../../src/utils/logger.mts'

vi.mock('../../../../../src/commands/scan/fetch-diff-scan.mts', () => ({
  fetchDiffScan: vi.fn(),
}))
vi.mock('../../../../../src/commands/scan/output-diff-scan.mts', () => ({
  outputDiffScan: vi.fn(),
}))

vi.mock('../../../../../src/commands/scan/legal-artifacts.mts', () => ({
  writeSocketLegalArtifacts: vi.fn(),
}))

describe('handling diff scan results', () => {
  beforeEach(() => {
    vi.clearAllMocks()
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
      pythonJsonFormat: false,
      pythonJsonContext: {},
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
      pythonJsonFormat: false,
      pythonJsonContext: {},
      depth: 2,
      file: '',
      outputKind: 'json',
      strictBlocking: false,
    })
    expect(onDiffReport).toHaveBeenCalledWith('diff-id', {
      blocking: false,
      incomplete: false,
      reportUrl: null,
    })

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
})
