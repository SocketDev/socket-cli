import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { resolveCompanionPaths } from '../../../../../src/commands/scan/companion-artifacts.mts'
import { handleDiffScan } from '../../../../../src/commands/scan/handle-diff-scan.mts'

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

describe('Python diff JSON and companion artifact acceptance', () => {
  let directory: string | undefined

  afterEach(async () => {
    process.exitCode = 0
    vi.clearAllMocks()
    if (directory) {
      await fs.rm(directory, { recursive: true, force: true })
      directory = undefined
    }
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
    'writes matching versioned JSON and all companions for a $name',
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
        pythonJsonFormat: true,
        strictBlocking: false,
      })

      const emitted = JSON.parse(await fs.readFile(versionedJson, 'utf8'))
      const saved = JSON.parse(await fs.readFile(paths.jsonFile!, 'utf8'))
      expect(saved).toEqual(emitted)
      expect(saved).toMatchObject({
        schema_version: 'python-v1',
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
