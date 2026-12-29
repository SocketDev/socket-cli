import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  fetchCycloneDxExport,
  resolveCompanionPaths,
  writeArtifactFiles,
  writeCompanionArtifacts,
} from '../../../../../src/commands/scan/companion-artifacts.mts'
import { createSkippedDiffReport } from '../../../../../src/commands/scan/diff-report.mts'

const queryApiSafeJson = vi.hoisted(() => vi.fn())
vi.mock('../../../../../src/utils/api.mts', () => ({ queryApiSafeJson }))

describe('companion artifacts', () => {
  let directory: string
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-reports-'))
    queryApiSafeJson.mockReset()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.rm(directory, { recursive: true, force: true })
  })
  it('chooses all four Python names and only the requested paths when saving individual files', () => {
    expect(resolveCompanionPaths(true, { summaryFile: 'custom.txt' })).toEqual({
      jsonFile: 'socket-report.json',
      summaryFile: 'custom.txt',
      reportLinkFile: 'socket-report-link.txt',
      sbomFile: 'socket-sbom.json',
    })
    expect(
      Object.values(
        resolveCompanionPaths(false, { sbomFile: 'cdx.json' }),
      ).filter(Boolean),
    ).toEqual(['cdx.json'])
  })
  it('writes the versioned report, the verdict, the report URL and the head scan SBOM', async () => {
    const report = {
      ...createSkippedDiffReport(),
      comparison_status: 'complete' as const,
      decision: 'pass' as const,
      head_scan_id: 'head',
      diff_scan_id: 'diff',
      report_url: 'https://socket.dev/report',
    }
    const sbom = { bomFormat: 'CycloneDX', components: [] }
    queryApiSafeJson.mockResolvedValue({ ok: true, data: sbom })
    const paths = {
      jsonFile: path.join(directory, 'output', 'diff.json'),
      summaryFile: path.join(directory, 'summary'),
      sbomFile: path.join(directory, 'bom'),
      reportLinkFile: path.join(directory, 'link'),
    }
    const rawReport = {
      ...report,
      data: { diff_scan: { artifacts: { unchanged: ['pkg'] } } },
    }
    await writeCompanionArtifacts(rawReport, 'team', paths)
    expect(queryApiSafeJson.mock.calls[0]?.[0]).toBe(
      'orgs/team/export/cdx/head',
    )
    expect(JSON.parse(await fs.readFile(paths.jsonFile, 'utf8'))).toEqual(
      report,
    )
    expect(JSON.parse(await fs.readFile(paths.sbomFile, 'utf8'))).toEqual(sbom)
    expect(await fs.readFile(paths.summaryFile, 'utf8')).toBe(
      'No issues found\n',
    )
    expect(await fs.readFile(paths.reportLinkFile, 'utf8')).toBe(
      report.report_url + '\n',
    )
  })
  it('records a skipped comparison without fetching an SBOM or inventing a link', async () => {
    const summaryFile = path.join(directory, 'summary')
    await writeCompanionArtifacts(createSkippedDiffReport(), 'team', {
      summaryFile,
      reportLinkFile: path.join(directory, 'link'),
    })
    expect(await fs.readdir(directory)).toEqual(['summary'])
    expect(await fs.readFile(summaryFile, 'utf8')).toMatch(
      /skipped.*not-evaluated/,
    )
    expect(queryApiSafeJson).not.toHaveBeenCalled()
  })
  it('keeps the diff report and explains why the SBOM could not be exported', async () => {
    const jsonFile = path.join(directory, 'json')
    const sbomFile = path.join(directory, 'sbom')
    const report = createSkippedDiffReport()
    await expect(
      writeCompanionArtifacts(report, 'team', { sbomFile }),
    ).rejects.toThrow('head scan ID')
    queryApiSafeJson.mockResolvedValue({
      ok: false,
      message: 'Socket API error',
      cause: '403 Forbidden: missing report:read',
    })
    await expect(
      writeCompanionArtifacts({ ...report, head_scan_id: 'head' }, 'team', {
        jsonFile,
        sbomFile,
      }),
    ).rejects.toThrow(
      'Could not export the SBOM for scan head: 403 Forbidden: missing report:read',
    )
    expect(await fs.readdir(directory)).toEqual(['json'])
    expect(JSON.parse(await fs.readFile(jsonFile, 'utf8'))).toEqual({
      ...report,
      head_scan_id: 'head',
    })
    queryApiSafeJson.mockResolvedValue({ ok: true, data: [] })
    await expect(fetchCycloneDxExport('team', 'head')).rejects.toThrow(
      'Expected a CycloneDX',
    )
  })
  it.each(['EPERM', 'ENOTSUP'])(
    'publishes once when hard links fail with %s',
    async code => {
      vi.spyOn(fs, 'link').mockRejectedValue(
        Object.assign(new Error('Hard links unavailable'), { code }),
      )
      const destination = path.join(directory, 'report')
      await writeArtifactFiles([{ path: destination, content: 'original' }])
      await expect(
        writeArtifactFiles([
          { path: path.join(directory, 'second'), content: 'second' },
          { path: destination, content: 'replacement' },
        ]),
      ).rejects.toMatchObject({ code: 'EEXIST' })
      expect(await fs.readdir(directory)).toEqual(['report'])
      expect(await fs.readFile(destination, 'utf8')).toBe('original')
    },
  )
  it('removes files from the failed attempt and preserves a pre-existing destination', async () => {
    const existing = path.join(directory, 'existing')
    await fs.writeFile(existing, 'original')
    await expect(
      writeArtifactFiles([
        { path: path.join(directory, 'new'), content: 'new' },
        { path: existing, content: 'replacement' },
      ]),
    ).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await fs.readdir(directory)).toEqual(['existing'])
    expect(await fs.readFile(existing, 'utf8')).toBe('original')
  })
})
