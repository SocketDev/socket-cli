import { describe, expect, it } from 'vitest'

import { selectReachabilityInputs } from '../../../../../src/commands/scan/filter-to-pregenerated-sboms.mts'
import { performReachabilityAnalysis } from '../../../../../src/commands/scan/perform-reachability-analysis.mts'
import { parseReachFlags } from '../../../../../src/commands/scan/reachability-flags.mts'
import { makeReachabilityOptions } from '../../../../reachability-options.mts'

const supportedFiles = {
  cdx: { json: { pattern: 'bom.json' }, xml: { pattern: 'bom.xml' } },
  socket: { facts: { pattern: '*.socket.facts.json' } },
  spdx: { json: { pattern: '*.spdx.json' } },
}
const report = { cwd: '/repo', outputPath: 'previous/bom.json' }
const onlySboms = { reach: true, reachUseOnlyPregeneratedSboms: true }
const npmCdx = {
  reach: true,
  reachUseCdxVersions: true,
  reachEcosystems: ['npm'],
}

describe('selectReachabilityInputs', () => {
  const manifests = ['package.json', 'package-lock.json', 'api/go.mod']
  const sboms = [
    'bom.json',
    '.hidden/bom.json',
    'app/BOM.XML',
    'app/image.spdx.json',
    'java/pom.xml.socket.facts.json',
  ]
  const paths = [...manifests, ...sboms]

  it('keeps all inputs by default', () => {
    expect(
      selectReachabilityInputs(
        paths,
        supportedFiles,
        parseReachFlags({ reach: true }),
        report,
      ),
    ).toEqual({ reachPaths: paths, scanPaths: paths })
  })

  it('keeps manifests for project discovery with the existing SBOM flag', () => {
    expect(
      selectReachabilityInputs(
        paths,
        supportedFiles,
        parseReachFlags(onlySboms),
        report,
      ),
    ).toEqual({ reachPaths: paths, scanPaths: sboms })
  })

  it('keeps workspace manifests even when npm was selected explicitly', () => {
    const files = ['package.json', 'app/package.json', 'bom.json']
    const options = parseReachFlags({ ...onlySboms, reachEcosystems: ['npm'] })
    expect(
      selectReachabilityInputs(files, supportedFiles, options, report),
    ).toEqual({
      reachPaths: files,
      scanPaths: ['bom.json'],
    })
  })

  it('never submits manifests as SBOMs when the server has no patterns', () => {
    expect(
      selectReachabilityInputs(
        manifests,
        {},
        parseReachFlags(onlySboms),
        report,
      ),
    ).toEqual({
      reachPaths: manifests,
      scanPaths: [],
    })
  })

  it.each(['bom.json', 'app/BOM.XML'])(
    'sends only %s with the npm opt-in',
    cdx => {
      const files = [
        ...manifests,
        cdx,
        '.socket.facts.json',
        'app/.socket.facts.json',
        '/repo/previous/bom.json',
      ]
      expect(
        selectReachabilityInputs(
          files,
          supportedFiles,
          parseReachFlags(npmCdx),
          report,
        ),
      ).toEqual({ reachPaths: [cdx], scanPaths: [cdx] })
    },
  )

  it.each([
    { files: ['package.json', '.socket.facts.json'] },
    { files: ['app/image.spdx.json'] },
    { files: ['bom.json', 'app/BOM.XML'] },
    { files: ['bom.json', 'app/image.spdx.json'] },
    { files: ['bom.json', 'java/pom.xml.socket.facts.json'] },
  ])(
    'rejects ambiguous or missing CDX input in $files even with fallback',
    ({ files }) => {
      const options = parseReachFlags({
        ...npmCdx,
        reachFallbackToRegularScan: true,
      })
      expect(() =>
        selectReachabilityInputs(files, supportedFiles, options, report),
      ).toThrow('exactly one CycloneDX SBOM')
    },
  )
})

it('treats a previous report without an input SBOM as a usage error', async () => {
  const result = await performReachabilityAnalysis({
    orgSlug: 'test-org',
    packagePaths: ['.socket.facts.json'],
    reachabilityOptions: {
      ...makeReachabilityOptions(),
      reachUseOnlyPregeneratedSboms: true,
    },
    target: '.',
  })
  expect(result).toMatchObject({
    ok: false,
    code: 2,
    usageError: true,
    message: 'No pregenerated SBOMs found for reachability analysis.',
  })
})
