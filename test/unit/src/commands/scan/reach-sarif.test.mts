import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { loadDiffSarifReachability } from '../../../../../src/commands/scan/diff-sarif-reachability.mts'
import { createReachabilitySarif } from '../../../../../src/commands/scan/reach-sarif.mts'
import { expectValidSarif } from '../../../../utils/sarif.mts'

function component(version: string, state: string) {
  return {
    type: 'npm',
    namespace: '@example',
    name: 'lib',
    version,
    manifestFiles: [
      'app one/package-lock.json',
      { file: 'package-lock.json' },
      'package-lock.json',
    ],
    vulnerabilities: [{ ghsaId: 'GHSA-a', cveId: 'CVE-b' }],
    reachability: [{ ghsa_id: 'GHSA-a', reachability: [{ type: state }] }],
  }
}
const facts = {
  components: [
    component('1.0.0', 'reachable'),
    component('2.0.0', 'unknown'),
    component('3.0.0', 'unreachable'),
    component('4.0.0', 'not_applicable'),
  ],
}

describe('full-scan SARIF', () => {
  it.each([
    [null, 'root'],
    [
      { components: [{ reachability: [{ ghsa_id: 42 }] }] },
      'components.0.reachability.0.ghsa_id',
    ],
    [
      { components: [{ reachability: [{ cve_id: false }] }] },
      'components.0.reachability.0.cve_id',
    ],
    [
      { components: [{ manifestFiles: [{ start: '2' }] }] },
      'components.0.manifestFiles.0',
    ],
    [
      { components: [{ vulnerabilities: [{ severity: false }] }] },
      'components.0.vulnerabilities.0.severity',
    ],
    [
      { components: [{ reachability: [{ reachability: [{}] }] }] },
      'components.0.reachability.0.reachability.0.type',
    ],
  ] as const)('reports the invalid field in %j', (input, field) => {
    expect(() => createReachabilitySarif(input, 'instance', 'all')).toThrow(
      `Invalid reachability facts at ${field}: Invalid input`,
    )
  })

  it('reports the original index and skips later batches after a bad component', () => {
    const components = Array(4096).fill({})
    components[1280] = { reachability: [{ reachability: [{}] }] }
    Object.defineProperty(components, 4095, {
      get() {
        throw new Error('Read past the first invalid batch')
      },
    })
    expect(() =>
      createReachabilitySarif({ components }, 'instance', 'all'),
    ).toThrow('components.1280.reachability.0.reachability.0.type')
  })

  it('requires the components list on the report itself at any size', () => {
    const input = Object.create({ components: Array(1025).fill({}) })
    expect(() => createReachabilitySarif(input, 'instance', 'all')).toThrow(
      'Invalid reachability facts at components',
    )
  })

  it('keeps the last component in a large report', () => {
    const last = component('1', 'reachable')
    const components = [...Array(1024).fill({}), last]
    expect(createReachabilitySarif({ components }, 'instance', 'all')).toEqual(
      createReachabilitySarif({ components: [last] }, 'instance', 'all'),
    )
  })

  it('ignores extra fields without changing the input or adding them to SARIF', () => {
    const comp = component('1', 'reachable')
    const input = { components: [Object.freeze({ ...comp, extra: 'ignored' })] }
    expect(createReachabilitySarif(input, 'instance', 'all')).toEqual(
      createReachabilitySarif({ components: [comp] }, 'instance', 'all'),
    )
  })

  it.each([
    [{ name: undefined }, 'package type and name or ID'],
    [{ type: 'not a type' }, 'Invalid package coordinates'],
    [{ manifestFiles: [{}] }, 'Missing manifest path'],
    [{ reachability: [{ reachability: [] }] }, 'Missing advisory ID'],
    [{ vulnerabilities: [{}] }, 'Missing vulnerability ID'],
  ] as const)(
    'rejects incomplete coordinates or evidence with an actionable error',
    (fields, message) => {
      const input = {
        components: [{ ...component('1', 'reachable'), ...fields }],
      }
      expect(() => createReachabilitySarif(input, 'instance', 'all')).toThrow(
        String(message),
      )
    },
  )

  it.each([
    [9, 'error'],
    [7, 'error'],
    [4, 'warning'],
    [3.9, 'note'],
  ])(
    'uses advisory score %s when reachability is pending',
    (severity, level) => {
      const input = {
        components: [
          {},
          {
            ...component('1', 'pending'),
            vulnerabilities: [{ ghsaId: 'GHSA-a', severity }],
          },
        ],
      }
      const report = createReachabilitySarif(input, 'instance', 'all')
      expect(report.runs[0]?.results[0]?.level).toBe(level)
    },
  )

  it.each([
    ['all', 6],
    ['reachable', 2],
    ['potentially', 2],
    ['reachable-or-potentially', 4],
  ] as const)('selects %s instances before grouping', (filter, count) => {
    const run = createReachabilitySarif(facts, 'instance', filter).runs[0]!
    expect(run.results).toHaveLength(count)
    expect(
      run.results[0]!.locations?.[0]?.physicalLocation.artifactLocation.uri,
    ).toBe('app%20one/package-lock.json')
  })

  it.each(['alert', 'instance'] as const)(
    'validates %s reports against the SARIF schema',
    grouping => {
      const report = createReachabilitySarif(facts, grouping, 'all')
      expectValidSarif(report)
    },
  )

  it.each([false, true])(
    'finds reachable evidence across workspaces and advisory aliases (reversed: %s)',
    reverse => {
      const entries = [
        { ghsa_id: 'GHSA-a', reachability: [{ type: 'not_applicable' }] },
        {
          cve_id: 'CVE-b',
          reachability: [{ type: 'unreachable' }, { type: 'reachable' }],
        },
      ]
      if (reverse) {
        entries.reverse()
      }
      const comp = {
        ...component('1', 'unknown'),
        reachability: entries,
      }
      const { results } = createReachabilitySarif(
        { components: [comp] },
        'instance',
        'reachable',
      ).runs[0]!
      expect(results).toHaveLength(2)
      expect(results[0]).toMatchObject({
        level: 'error',
        properties: { reachability: 'reachable' },
      })
    },
  )

  it.each(['instance', 'alert'] as const)(
    'preserves the selected manifest range in %s results',
    grouping => {
      const comp = {
        ...component('1', 'reachable'),
        manifestFiles: [
          'a.lock',
          { file: 'b.lock', start: 3, end: 4 },
          { file: 'a.lock', start: 12, end: 14 },
          { file: 'a.lock', start: 8, end: 9 },
        ],
      }
      const report = createReachabilitySarif(
        { components: [comp] },
        grouping,
        'all',
      )
      expectValidSarif(report)
      expect(
        report.runs[0]!.results[0]!.locations?.[0]?.physicalLocation,
      ).toEqual({
        artifactLocation: { uri: 'a.lock' },
        region: { startLine: 8, endLine: 9 },
      })
    },
  )

  it('omits unknown manifest ranges and ignores a backwards end line', () => {
    const comp = {
      ...component('1', 'reachable'),
      manifestFiles: [
        'a',
        { file: 'b', start: 0, end: 0 },
        { file: 'c', start: 3, end: 1 },
      ],
    }
    const run = createReachabilitySarif(
      { components: [comp] },
      'instance',
      'all',
    ).runs[0]!
    expect(
      run.results.map(result => result.locations?.[0]?.physicalLocation.region),
    ).toEqual([undefined, undefined, { startLine: 3 }])
  })

  it('groups the same advisory across versions, including all selected manifests and states', () => {
    const run = createReachabilitySarif(
      facts,
      'alert',
      'reachable-or-potentially',
    ).runs[0]!
    expect(run.results).toHaveLength(1)
    expect(run.results[0]).toMatchObject({
      level: 'error',
      properties: {
        reachability: 'reachable',
        reachabilityStates: ['reachable', 'unknown'],
        versions: ['1.0.0', '2.0.0'],
        manifestUris: ['app one/package-lock.json', 'package-lock.json'],
        purls: ['pkg:npm/%40example/lib@1.0.0', 'pkg:npm/%40example/lib@2.0.0'],
      },
    })
  })
  it.each([false, true])(
    'uses the same verdict for the grouped alert level and state (reversed: %s)',
    reverse => {
      const components = [
        component('1', 'unreachable'),
        component('2', 'unknown'),
      ]
      if (reverse) {
        components.reverse()
      }
      const { results } = createReachabilitySarif(
        { components },
        'alert',
        'all',
      ).runs[0]!
      expect(results).toHaveLength(1)
      expect(results[0]).toMatchObject({
        level: 'error',
        properties: {
          reachability: 'unknown',
          reachabilityStates: ['unknown', 'unreachable'],
        },
      })
    },
  )
  it('honors undeterminable evidence and skips vulnerabilities without a matching applicable entry', () => {
    const comp = {
      ...component('2.0.0', 'unknown'),
      reachability: [],
      vulnerabilities: [
        {
          cveId: 'CVE-a',
          reachabilityData: { undeterminableReachability: true },
        },
        { cveId: 'CVE-b', reachabilityData: {} },
      ],
      manifestFiles: [],
    }
    const run = createReachabilitySarif(
      { components: [comp] },
      'instance',
      'potentially',
    ).runs[0]!
    expect(run.results).toHaveLength(1)
    expect(run.results[0]).toMatchObject({
      properties: { cveId: 'CVE-a', reachability: 'unknown' },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: 'pkg:npm/%40example/lib@2.0.0' },
          },
        },
      ],
    })
  })
  it('distinguishes empty facts from invalid facts and unknown verdict strings', () => {
    expect(
      createReachabilitySarif({ components: [] }, 'instance', 'all').runs[0]!
        .results,
    ).toEqual([])
    expect(() => createReachabilitySarif({}, 'instance', 'all')).toThrow(
      'components',
    )
    expect(() =>
      createReachabilitySarif(
        { components: [facts.components[0], { vulnerabilities: 'broken' }] },
        'instance',
        'all',
      ),
    ).toThrow('vulnerabilities')
    const other = { components: [component('1', 'new-verdict')] }
    expect(
      createReachabilitySarif(other, 'instance', 'reachable').runs[0]!.results,
    ).toEqual([])
    expect(
      createReachabilitySarif(other, 'instance', 'all').runs[0]!.results[0],
    ).toMatchObject({ properties: { reachability: 'new_verdict' } })
  })
})

describe('reachability facts for diff SARIF', () => {
  it.each([
    [undefined, 'Could not read reachability facts'],
    ['{', 'The file is not valid JSON'],
    ['{}', 'Invalid reachability facts at components'],
  ])('reports an unusable facts file (%s)', async (contents, message) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'socket-diff-facts-'))
    try {
      const filename = path.join(dir, 'facts.json')
      if (contents !== undefined) {
        await writeFile(filename, contents)
      }
      await expect(loadDiffSarifReachability(filename)).rejects.toThrow(message)
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
  })

  it('matches advisory aliases only for reachable package versions', async ({
    onTestFinished,
  }) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'socket-diff-facts-'))
    onTestFinished(() => rm(dir, { force: true, recursive: true }))
    const filename = path.join(dir, 'facts.json')
    await writeFile(filename, JSON.stringify(facts))
    const reachable = await loadDiffSarifReachability(filename)
    const alert = {
      error: false,
      purl: 'pkg:npm/%40example/lib@1.0.0',
      props: { cve_id: ' cve-b ' },
    }
    expect(reachable(alert)).toBe(true)
    expect(reachable({ ...alert, purl: 'pkg:npm/%40example/lib@3.0.0' })).toBe(
      false,
    )
    expect(reachable({ ...alert, props: { cve_id: 'CVE-other' } })).toBe(false)
  })
})
