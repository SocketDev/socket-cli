import { beforeEach, describe, expect, it, vi } from 'vitest'

const { sendApiRequest } = vi.hoisted(() => ({
  sendApiRequest: vi.fn(),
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
} from '../../../../../src/commands/scan/legal-artifacts.mts'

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
      fetchLicenseMetadata('my-org', [artifact]),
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
      'orgs/my-org/purl?licenseattrib=true&licensedetails=true',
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
