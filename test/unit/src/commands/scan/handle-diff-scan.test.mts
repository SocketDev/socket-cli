import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchDiffScan } from '../../../../../src/commands/scan/fetch-diff-scan.mts'
import {
  handleDiffScan,
  handlePrDiffScan,
} from '../../../../../src/commands/scan/handle-diff-scan.mts'
import { outputDiffScan } from '../../../../../src/commands/scan/output-diff-scan.mts'

vi.mock('../../../../../src/commands/scan/fetch-diff-scan.mts', () => ({
  fetchDiffScan: vi.fn(),
}))
vi.mock('../../../../../src/commands/scan/output-diff-scan.mts', () => ({
  outputDiffScan: vi.fn(),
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
          artifacts: { added: [], updated: [], replaced: [] },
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

  it('calls the PR report callback only after a successful diff output', async () => {
    const result = {
      ok: true,
      data: {
        diff_scan: {
          id: 'diff-id',
          artifacts: { added: [], updated: [], replaced: [] },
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
