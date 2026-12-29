import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { resolveCompanionPaths } from '../../../../../src/commands/scan/companion-artifacts.mts'
import { handleDiffScan } from '../../../../../src/commands/scan/handle-diff-scan.mts'
import { logger } from '../../../../../src/utils/logger.mts'

const fetchDiffScan = vi.hoisted(() => vi.fn())
const queryApiSafeJson = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/commands/scan/fetch-diff-scan.mts', () => ({
  fetchDiffScan,
}))
vi.mock('../../../../../src/utils/api.mts', () => ({ queryApiSafeJson }))

const emptyArtifacts = {
  added: [],
  removed: [],
  replaced: [],
  unchanged: [],
  updated: [],
}

function completeDiff(added: Array<Record<string, unknown>> = []) {
  return {
    diff_scan: {
      id: 'diff-id',
      before_full_scan: {
        id: 'base-id',
        html_url: 'https://socket.dev/example/reports/base-id',
      },
      after_full_scan: {
        id: 'head-id',
        html_url: 'https://socket.dev/example/reports/head-id',
      },
      html_url: 'https://socket.dev/example/reports/diff-id',
      artifacts: { ...emptyArtifacts, added },
    },
  }
}

describe('Scan diff JSON and companion artifact acceptance', () => {
  let directory: string | undefined

  afterEach(async () => {
    process.exitCode = 0
    vi.restoreAllMocks()
    vi.clearAllMocks()
    if (directory) {
      await fs.rm(directory, { recursive: true, force: true })
      directory = undefined
    }
  })

  it('keeps the API exit code, one JSON result, and available files when the diff fails', async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-diff-e2e-'))
    fetchDiffScan.mockResolvedValue({
      ok: false,
      code: 7,
      message: 'Scan failed',
    })
    const stdout = vi.spyOn(logger, 'log')
    const jsonFile = path.join(directory, 'report.json')
    const summaryFile = path.join(directory, 'summary')
    await handleDiffScan({
      companionPaths: resolveCompanionPaths(true, {
        jsonFile,
        summaryFile,
        sbomFile: path.join(directory, 'sbom'),
        reportLinkFile: path.join(directory, 'link'),
      }),
      depth: 0,
      file: '-',
      id1: 'base',
      id2: 'head',
      orgSlug: 'example',
      outputKind: 'json',
      strictBlocking: false,
    })
    expect(process.exitCode).toBe(7)
    expect(stdout).toHaveBeenCalledTimes(1)
    expect(JSON.parse(stdout.mock.calls[0]![0])).toEqual(
      JSON.parse(await fs.readFile(jsonFile, 'utf8')),
    )
    expect(await fs.readFile(summaryFile, 'utf8')).toContain('incomplete')
    expect((await fs.readdir(directory)).sort()).toEqual([
      'report.json',
      'summary',
    ])
    expect(queryApiSafeJson).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'blocking diff',
      result: completeDiff([
        {
          id: 'pkg-id',
          type: 'npm',
          name: 'vulnerable-package',
          version: '1.2.3',
          alerts: [
            {
              action: 'error',
              type: 'supply-chain',
              key: 'alert-id',
              props: { cveId: 'CVE-2026-1234' },
            },
          ],
        },
      ]),
      expectedDecision: 'fail',
      expectedSummary: 'Blocking:',
      expectedExitCode: 1,
    },
    {
      name: 'diff with no findings',
      result: completeDiff(),
      expectedDecision: 'pass',
      expectedSummary: 'No issues found',
      expectedExitCode: 0,
    },
  ])(
    'writes full JSON, a saved summary, and all companions for a $name',
    async ({ expectedDecision, expectedExitCode, expectedSummary, result }) => {
      directory = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-diff-e2e-'))
      fetchDiffScan.mockResolvedValue({ ok: true, data: result })
      const sbom = { bomFormat: 'CycloneDX', components: [{ name: 'fixture' }] }
      queryApiSafeJson.mockResolvedValue({ ok: true, data: sbom })
      const versionedJson = path.join(directory, 'diff.json')
      const paths = resolveCompanionPaths(true, {
        jsonFile: path.join(directory, 'socket-report.json'),
        summaryFile: path.join(directory, 'socket-summary.txt'),
        reportLinkFile: path.join(directory, 'socket-report-link.txt'),
        sbomFile: path.join(directory, 'socket-sbom.json'),
      })

      await handleDiffScan({
        companionPaths: paths,
        depth: 0,
        file: versionedJson,
        id1: 'base-id',
        id2: 'head-id',
        orgSlug: 'example',
        outputKind: 'json',
        strictBlocking: false,
      })

      const emitted = JSON.parse(await fs.readFile(versionedJson, 'utf8'))
      const saved = JSON.parse(await fs.readFile(paths.jsonFile!, 'utf8'))
      const { data, ...summary } = emitted
      expect(data.diff_scan).toBeDefined()
      expect(saved).toEqual(summary)
      expect(saved).toMatchObject({
        schema_version: '1',
        comparison_status: 'complete',
        decision: expectedDecision,
        base_scan_id: 'base-id',
        head_scan_id: 'head-id',
        diff_scan_id: 'diff-id',
        report_url: 'https://socket.dev/example/reports/head-id',
      })
      expect(await fs.readFile(paths.summaryFile!, 'utf8')).toContain(
        expectedSummary,
      )
      expect(await fs.readFile(paths.reportLinkFile!, 'utf8')).toBe(
        'https://socket.dev/example/reports/head-id\n',
      )
      expect(JSON.parse(await fs.readFile(paths.sbomFile!, 'utf8'))).toEqual(
        sbom,
      )
      expect(queryApiSafeJson).toHaveBeenCalledWith(
        'orgs/example/export/cdx/head-id',
        'a CycloneDX SBOM export',
      )
      expect(process.exitCode).toBe(expectedExitCode)
    },
  )
})
