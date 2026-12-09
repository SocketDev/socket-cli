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
import { createSkippedPythonDiffJson } from '../../../../../src/commands/scan/python-diff-json.mts'

const queryApiSafeJson = vi.hoisted(() => vi.fn())
vi.mock('../../../../../src/utils/api.mts', () => ({ queryApiSafeJson }))

describe('companion artifacts', () => {
  let directory: string
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-reports-'))
    queryApiSafeJson.mockReset()
  })
  afterEach(async () => {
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
      ...createSkippedPythonDiffJson(),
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
    await writeCompanionArtifacts(report, 'team', paths)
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
    await writeCompanionArtifacts(createSkippedPythonDiffJson(), 'team', {
      summaryFile,
      reportLinkFile: path.join(directory, 'link'),
    })
    expect(await fs.readdir(directory)).toEqual(['summary'])
    expect(await fs.readFile(summaryFile, 'utf8')).toMatch(
      /skipped.*not-evaluated/,
    )
    expect(queryApiSafeJson).not.toHaveBeenCalled()
  })
  it('leaves no files on export failure and rejects a missing scan ID', async () => {
    const jsonFile = path.join(directory, 'json')
    const sbomFile = path.join(directory, 'sbom')
    const report = createSkippedPythonDiffJson()
    await expect(
      writeCompanionArtifacts(report, 'team', { jsonFile, sbomFile }),
    ).rejects.toThrow('head scan ID')
    queryApiSafeJson.mockResolvedValue({ ok: false, message: 'Forbidden' })
    await expect(
      writeCompanionArtifacts({ ...report, head_scan_id: 'head' }, 'team', {
        jsonFile,
        sbomFile,
      }),
    ).rejects.toThrow('Forbidden')
    expect(await fs.readdir(directory)).toEqual([])
    queryApiSafeJson.mockResolvedValue({ ok: true, data: [] })
    await expect(fetchCycloneDxExport('team', 'head')).rejects.toThrow(
      'Expected a CycloneDX',
    )
  })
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
