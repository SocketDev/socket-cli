import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const { fetchScanData, sendApiRequest } = vi.hoisted(() => ({
  fetchScanData: vi.fn(),
  sendApiRequest: vi.fn(),
}))
vi.mock('../../../../../src/commands/scan/fetch-report-data.mts', () => ({
  fetchScanData,
}))
vi.mock('../../../../../src/utils/api.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/api.mts')
  >()),
  sendApiRequest,
}))

import {
  buildSocketLicenseArtifact,
  fetchLicenseMetadata,
  writeSocketLegalArtifacts,
} from '../../../../../src/commands/scan/legal-artifacts.mts'
import { createSkippedPythonDiffJson } from '../../../../../src/commands/scan/python-diff-json.mts'

import type { SocketArtifact } from '../../../../../src/utils/alert/artifact.mts'

describe('buildSocketLicenseArtifact', () => {
  beforeEach(() => vi.clearAllMocks())
  it('preserves authoritative license metadata and package identity', () => {
    const artifact = {
      id: 'npm:pkg@1.2.3',
      name: 'pkg',
      version: '1.2.3',
      type: 'npm',
      direct: true,
      url: 'https://socket.dev/npm/package/pkg/overview/1.2.3',
      license: 'MIT',
      licenseDetails: [{ spdxExpr: 'MIT', name: 'MIT License' }],
      licenseAttrib: [{ attribText: 'Copyright 2026' }],
      purl: 'pkg:npm/pkg@1.2.3',
    } as unknown as SocketArtifact

    expect(buildSocketLicenseArtifact([artifact])).toEqual({
      'npm:pkg@1.2.3': {
        id: 'npm:pkg@1.2.3',
        name: 'pkg',
        version: '1.2.3',
        ecosystem: 'npm',
        direct: true,
        url: 'https://socket.dev/npm/package/pkg/overview/1.2.3',
        license: 'MIT',
        licenseDetails: [{ spdxExpr: 'MIT', name: 'MIT License' }],
        licenseAttrib: [{ attribText: 'Copyright 2026' }],
        purl: 'pkg:npm/pkg@1.2.3',
      },
    })
  })

  it('uses explicit null defaults and skips records without package IDs', () => {
    const artifact = {
      id: 'npm:unknown@1',
      type: 'npm',
    } as unknown as SocketArtifact

    expect(buildSocketLicenseArtifact([artifact])).toEqual({
      'npm:unknown@1': {
        id: 'npm:unknown@1',
        name: null,
        version: null,
        ecosystem: 'npm',
        direct: false,
        url: null,
        license: null,
        licenseDetails: null,
        licenseAttrib: null,
        purl: null,
      },
    })
    expect(
      buildSocketLicenseArtifact([
        { type: 'npm' } as unknown as SocketArtifact,
      ]),
    ).toEqual({})
  })

  it('joins enriched metadata for scoped PURLs without losing attribution fields', () => {
    const packageArtifact = {
      id: 'npm:@example/widget@1.2.3',
      type: 'npm',
      namespace: '@example',
      name: 'widget',
      version: '1.2.3',
      direct: true,
    } as unknown as SocketArtifact
    const metadata = {
      type: 'npm',
      namespace: '@example',
      name: 'widget',
      version: '1.2.3',
      inputPurl: 'pkg:npm/%40example/widget@1.2.3',
      licenseAttrib: [{ attribText: 'Copyright 2026' }],
      licenseDetails: [{ spdxExpr: 'MIT' }],
    } as unknown as SocketArtifact & { inputPurl: string }

    const [entry] = Object.values(
      buildSocketLicenseArtifact([packageArtifact], [metadata]),
    )
    expect(entry).toMatchObject({
      purl: 'pkg:npm/%40example/widget@1.2.3',
      licenseAttrib: [{ attribText: 'Copyright 2026' }],
      licenseDetails: [{ spdxExpr: 'MIT' }],
    })
  })

  it('reads license fields from the PURL NDJSON API and sends canonical scoped PURLs', async () => {
    sendApiRequest.mockResolvedValue({
      ok: true,
      data: `${JSON.stringify({
        type: 'npm',
        namespace: '@example',
        name: 'widget',
        version: '1.2.3',
        inputPurl: 'pkg:npm/%40example/widget@1.2.3',
        license: 'MIT',
        licenseAttrib: [{ attribText: 'Copyright 2026' }],
      })}\n${JSON.stringify({ _type: 'summary', value: {} })}\n`,
    })
    const artifact = {
      id: 'widget-id',
      type: 'npm',
      namespace: '@example',
      name: 'widget',
      version: '1.2.3',
    } as unknown as SocketArtifact

    await expect(
      fetchLicenseMetadata('my-org', [
        artifact,
        { ...artifact, id: 'second-widget-id' },
      ]),
    ).resolves.toMatchObject({
      ok: true,
      data: [
        {
          inputPurl: 'pkg:npm/%40example/widget@1.2.3',
          licenseAttrib: [{ attribText: 'Copyright 2026' }],
        },
      ],
    })
    expect(sendApiRequest).toHaveBeenCalledWith(
      'orgs/my-org/purl?licenseattrib=true&licensedetails=true&purlErrors=true',
      {
        method: 'POST',
        body: {
          components: [{ purl: 'pkg:npm/%40example/widget@1.2.3' }],
        },
        description: 'license metadata',
        commandPath: 'scan:diff',
        responseFormat: 'text',
      },
    )
  })

  it('propagates request failures and rejects non-object metadata rows', async () => {
    const artifacts = [
      { type: 'npm', name: 'example', version: '1' },
    ] as SocketArtifact[]
    const failure = { ok: false, message: 'not authorized' }
    sendApiRequest.mockResolvedValueOnce(failure)
    await expect(fetchLicenseMetadata('org', artifacts)).resolves.toEqual(
      failure,
    )
    sendApiRequest.mockResolvedValueOnce({ ok: true, data: 'null' })
    await expect(fetchLicenseMetadata('org', artifacts)).resolves.toMatchObject(
      { ok: false, cause: expect.stringContaining('non-object row') },
    )
  })

  it('chunks PURL metadata requests at the documented 1024-item limit', async () => {
    sendApiRequest.mockResolvedValue({ ok: true, data: '' })
    const artifacts = Array.from(
      { length: 1025 },
      (_, index) =>
        ({
          type: 'npm',
          name: `pkg-${index}`,
          version: '1.0.0',
        }) as unknown as SocketArtifact,
    )

    await fetchLicenseMetadata('org', artifacts)

    expect(sendApiRequest).toHaveBeenCalledTimes(2)
    expect(sendApiRequest.mock.calls[0]?.[1].body).toMatchObject({
      components: expect.arrayContaining([
        { purl: 'pkg:npm/pkg-0@1.0.0' },
        { purl: 'pkg:npm/pkg-1023@1.0.0' },
      ]),
    })
    expect(sendApiRequest.mock.calls[0]?.[1].body.components).toHaveLength(1024)
    expect(sendApiRequest.mock.calls[1]?.[1].body.components).toHaveLength(1)
  })
})

describe('writeSocketLegalArtifacts', () => {
  const report = { ...createSkippedPythonDiffJson(), head_scan_id: 'head' }

  it.each([false, true])(
    'keeps legal_mode=%s in the saved comparison',
    async legalMode => {
      const directory = await fs.mkdtemp(
        path.join(os.tmpdir(), 'socket-license-'),
      )
      const jsonFile = path.join(directory, 'report.json')
      const licensesFile = path.join(directory, 'licenses.json')
      const comparison = { ...report, legal_mode: legalMode }
      fetchScanData.mockResolvedValueOnce({ ok: true, data: { scan: [] } })
      try {
        await writeSocketLegalArtifacts(comparison, 'org', {
          jsonFile,
          licensesFile,
        })
        expect(JSON.parse(await fs.readFile(jsonFile, 'utf8'))).toEqual(
          comparison,
        )
      } finally {
        await fs.rm(directory, { recursive: true, force: true })
      }
    },
  )

  it('exports direct license attribution from the head scan in FOSSA format', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-fossa-'))
    onTestFinished(() => fs.rm(directory, { recursive: true, force: true }))
    const jsonFile = path.join(directory, 'analyze.json')
    const licensesFile = path.join(directory, 'attribution.json')
    fetchScanData.mockResolvedValueOnce({
      ok: true,
      data: {
        scan: [
          {
            id: 'widget-id',
            name: 'widget',
            type: 'pypi',
            version: '1',
            direct: true,
            author: ['Maintainer'],
          },
          {
            id: 'lib-id',
            name: 'lib',
            type: 'golang',
            version: '1',
            topLevelAncestors: ['widget-id'],
          },
        ],
      },
    })
    sendApiRequest.mockResolvedValueOnce({
      ok: true,
      data: JSON.stringify({ inputPurl: 'pkg:pypi/widget@1', license: 'MIT' }),
    })
    await writeSocketLegalArtifacts(
      { ...report, comparison_status: 'complete' },
      'org',
      { jsonFile, licensesFile },
      'fossa',
    )
    expect(JSON.parse(await fs.readFile(licensesFile, 'utf8'))).toMatchObject({
      directDependencies: [
        {
          package: 'widget',
          source: 'pip',
          authors: ['Maintainer'],
          licenses: [{ name: 'MIT' }],
        },
      ],
      deepDependencies: [
        { package: 'lib', source: 'go', dependencyPaths: ['widget > lib'] },
      ],
    })
    expect(JSON.parse(await fs.readFile(jsonFile, 'utf8'))).toMatchObject({
      vulnerability: [],
      licensing: [],
    })
  })

  it('requires a head scan and a completed comparison for FOSSA output', async () => {
    await expect(
      writeSocketLegalArtifacts(createSkippedPythonDiffJson(), 'org', {}),
    ).rejects.toThrow('without a head scan ID')
    await expect(
      writeSocketLegalArtifacts(report, 'org', {}, 'fossa'),
    ).rejects.toThrow('complete scan comparison')
  })

  it('reports the API cause when the head scan cannot be read', async () => {
    fetchScanData.mockResolvedValueOnce({
      ok: false,
      message: 'Socket API error',
      cause: '403 Forbidden',
    })
    await expect(writeSocketLegalArtifacts(report, 'org', {})).rejects.toThrow(
      'Could not fetch package license data for scan head: 403 Forbidden',
    )
  })

  it.each([false, true])(
    'handles a per-package lookup error (retryable=%s)',
    async retryable => {
      const directory = await fs.mkdtemp(
        path.join(os.tmpdir(), 'socket-license-'),
      )
      const licensesFile = path.join(directory, 'licenses.json')
      fetchScanData.mockResolvedValueOnce({
        ok: true,
        data: {
          scan: [{ id: 'pkg-id', type: 'npm', name: 'pkg', version: '1' }],
        },
      })
      sendApiRequest.mockResolvedValueOnce({
        ok: true,
        data: JSON.stringify({
          _type: 'purlError',
          value: {
            inputPurl: 'pkg:npm/pkg@1',
            error: retryable ? 'Lookup timed out' : 'Package not found',
            retryable,
          },
        }),
      })
      try {
        const run = writeSocketLegalArtifacts(report, 'org', { licensesFile })
        if (retryable) {
          await expect(run).rejects.toThrow(
            'Retry the export to fetch license metadata for pkg:npm/pkg@1',
          )
          expect(await fs.readdir(directory)).toEqual([])
        } else {
          await run
          expect(
            JSON.parse(await fs.readFile(licensesFile, 'utf8')),
          ).toMatchObject({ 'pkg-id': { license: null, licenseAttrib: null } })
        }
      } finally {
        await fs.rm(directory, { recursive: true, force: true })
      }
    },
  )

  it('reports the parse error when license metadata is invalid', async () => {
    fetchScanData.mockResolvedValueOnce({
      ok: true,
      data: { scan: [{ type: 'npm', name: 'pkg', version: '1.0.0' }] },
    })
    sendApiRequest.mockResolvedValueOnce({ ok: true, data: '{' })
    await expect(writeSocketLegalArtifacts(report, 'org', {})).rejects.toThrow(
      /Could not fetch package license metadata: Could not parse license metadata NDJSON: .+/,
    )
  })
})
