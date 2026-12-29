import { describe, expect, it } from 'vitest'

import {
  availableDiffAlerts,
  createDiffReportFailure,
  createSkippedDiffReport,
  mapDiffScanToReport,
  mapFullScanAlerts,
} from '../../../../../src/commands/scan/diff-report.mts'

import type { DiffScanData } from '../../../../../src/commands/scan/fetch-diff-scan.mts'

const manifest = [{ file: 'package.json', start: 1, end: 4 }]

function artifact(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'artifact-1',
    type: 'npm',
    namespace: '@example',
    name: 'widget',
    version: '1.2.3',
    diffType: 'added',
    author: ['Example Author'],
    size: 12,
    head: [{ direct: true, manifestFiles: manifest }],
    base: [],
    capabilities: { envVars: true, networkAccess: false },
    alerts: [],
    ...overrides,
  }
}

function diffData(
  artifacts: Record<string, unknown[]> = {
    added: [],
    updated: [],
    removed: [],
    replaced: [],
    unchanged: [],
  },
): DiffScanData {
  return {
    diff_scan: {
      id: 'diff-id',
      before_full_scan: { id: 'base-id' },
      after_full_scan: {
        id: 'head-id',
        html_url: 'https://socket.dev/dashboard/org/acme/sbom/head-id',
        repository_slug: 'acme',
        branch: 'api-branch',
        commit_hash: 'api-commit',
      },
      html_url: 'https://socket.dev/dashboard/org/acme/diff/base-id/head-id',
      artifacts,
    },
  } as unknown as DiffScanData
}

describe('mapDiffScanToReport', () => {
  it.each([true, false])(
    'keeps both scan links separate from the diff (incomplete %s)',
    incomplete => {
      const data = diffData()
      const before = 'https://reports.example.org/base?q=1#old'
      const after = 'https://reports.example.org/head?q=2#new'
      data.diff_scan.before_full_scan.html_url = before
      data.diff_scan.after_full_scan.html_url = after
      data.incomplete = incomplete
      const report = mapDiffScanToReport({ ok: true, data })
      expect(report).toMatchObject({
        old_scan_id: 'base-id',
        new_scan_id: 'head-id',
        old_scan_url: before,
        new_scan_url: after,
        base_scan_id: 'base-id',
        head_scan_id: 'head-id',
        full_scan_id: 'head-id',
        report_url: after,
        diff_scan_id: 'diff-id',
        diff_url: data.diff_scan.html_url,
      })
    },
  )

  it('does not share arrays across empty reports', () => {
    const skipped = createSkippedDiffReport()
    const failed = createDiffReportFailure('failed', null)
    expect(skipped.new_alerts).not.toBe(failed.new_alerts)
    expect(skipped.new_packages).not.toBe(failed.new_packages)
  })

  it('marks malformed existing alerts as incomplete', () => {
    const data = diffData()
    data.diff_scan.artifacts.added.push(
      artifact({ existingAlerts: [null] }) as never,
    )
    expect(
      mapDiffScanToReport({ ok: true, data }, { strictBlocking: true }),
    ).toMatchObject({
      comparison_status: 'incomplete',
      decision: 'unknown',
      incomplete_fields: ['diff_scan.artifacts.added'],
    })
  })

  it('keeps the scan when some manifest entries are missing', () => {
    const data = diffData()
    data.diff_scan.artifacts.added.push(
      artifact({
        head: [null, { direct: true, manifestFiles: [null, ...manifest] }],
      }) as never,
    )
    expect(
      mapDiffScanToReport({ ok: true, data }).new_packages[0]?.introduced_by,
    ).toEqual([['direct', 'package.json']])
  })

  it('retains a new scan when there is no baseline', () => {
    const url = 'https://reports.example.org/head'
    expect(
      createDiffReportFailure('No baseline', null, {
        newScan: { id: 'head', url },
      }),
    ).toMatchObject({
      old_scan_id: null,
      old_scan_url: null,
      new_scan_id: 'head',
      new_scan_url: url,
      diff_scan_id: null,
      diff_url: null,
      decision: 'unknown',
    })
  })

  it('keeps the first direct row per version, scope, group and change type', () => {
    const score = { quality: 0, overall: 0.25, license: null }
    const first = artifact({
      id: 'z',
      namespace: '@z',
      base: [{ direct: true, manifestFiles: manifest }],
      score,
    })
    const added = [
      artifact({
        id: 'transitive',
        namespace: '@z',
        head: [{ direct: false }],
      }),
      first,
      artifact({ id: 'other-version', namespace: '@z', version: '2.0.0' }),
      artifact({ id: 'a', namespace: '@a' }),
      artifact({
        id: 'duplicate',
        namespace: '@z',
        alerts: [{ key: 'keep', action: 'warn', type: 'envVars' }],
      }),
      artifact({ id: 'one', type: 'maven', namespace: 'com.one' }),
      artifact({ id: 'two', type: 'maven', namespace: 'com.two' }),
      artifact({ id: 'bare', namespace: null }),
      artifact({ id: 'empty', namespace: '' }),
    ]
    const report = mapDiffScanToReport({
      ok: true,
      data: diffData({
        added,
        updated: [first, first],
        removed: [first, first],
        replaced: [first, first],
        unchanged: [],
      }),
    })
    expect(report.new_packages.map(pkg => pkg.id)).toEqual([
      'z',
      'other-version',
      'a',
      'one',
      'two',
      'bare',
    ])
    expect(report.new_alerts.map(alert => alert.key)).toEqual(['keep'])
    expect(report.new_packages[1]?.scores).toEqual({})
    for (const group of [
      report.new_packages,
      report.updated_packages,
      report.removed_packages,
      report.replaced_packages,
    ]) {
      expect(group[0]?.scores).toEqual(score)
      expect(group[0]?.scores).not.toBe(score)
      expect(group.filter(pkg => pkg.id === 'z')).toHaveLength(1)
    }
  })

  it('keeps distinct Maven paths and versions when strict mode combines alerts', () => {
    const alerts = [{ key: 'finding', action: 'warn', type: 'envVars' }]
    const row = (namespace: string, version: string) =>
      artifact({
        type: 'maven',
        namespace,
        version,
        alerts,
      })
    const data = diffData({
      added: [
        row('Org.example', 'V1'),
        row('org.example', 'V1'),
        row('org.example', 'v1'),
        row('/org.example/', 'v1'),
      ],
      updated: [],
      removed: [],
      replaced: [],
      unchanged: [],
    })
    const report = mapDiffScanToReport(
      { ok: true, data },
      { strictBlocking: true },
    )
    const expected = [
      'maven/Org.example/widget@V1',
      'maven/org.example/widget@V1',
      'maven/org.example/widget@v1',
    ]
    expect(report.new_packages.map(pkg => pkg.purl)).toEqual(expected)
    expect(report.new_alerts.map(alert => alert.purl).sort()).toEqual(expected)
  })

  it('keeps npm scopes and Maven groups on source labels', () => {
    const parents = [
      artifact({ id: 'a', namespace: '@one' }),
      artifact({ id: 'b', namespace: '@two' }),
      artifact({
        id: 'c',
        type: 'maven',
        namespace: 'com.one',
        head: [{ direct: true, manifestFiles: [{ file: 'pom.xml' }] }],
      }),
    ]
    const child = artifact({
      id: 'child',
      head: [{ direct: false, topLevelAncestors: ['a', 'b', 'c', 'a'] }],
      alerts: [{ key: 'warning', action: 'warn', type: 'envVars' }],
    })
    const report = mapDiffScanToReport({
      ok: true,
      data: diffData({
        added: [child],
        updated: [],
        removed: [],
        replaced: [],
        unchanged: parents,
      }),
    })
    expect(report.new_alerts[0]?.introduced_by).toEqual([
      ['npm/@one/widget@1.2.3', 'package.json'],
      ['npm/@two/widget@1.2.3', 'package.json'],
      ['maven/com.one/widget@1.2.3', 'pom.xml'],
    ])
  })

  it('keeps finding text and names the direct package behind a transitive finding', () => {
    const parent = artifact({ id: 'parent' })
    const child = artifact({
      id: 'child',
      name: 'child',
      head: [{ direct: false, topLevelAncestors: ['missing', 'parent'] }],
      alerts: [
        {
          key: 'finding',
          type: 'criticalCVE',
          action: 'warn',
          title: 'Example finding',
          description: 'Example finding details',
        },
      ],
    })
    const report = mapDiffScanToReport({
      ok: true,
      data: diffData({
        added: [child],
        updated: [],
        removed: [],
        replaced: [],
        unchanged: [parent],
      }),
    })
    expect(report.new_alerts).toEqual([
      expect.objectContaining({
        title: 'Example finding',
        description: 'Example finding details',
        direct: false,
        introduced_by: [['npm/@example/widget@1.2.3', 'package.json']],
      }),
    ])
  })

  it('uses flat link data when a diff has no head or base links', () => {
    const parent = artifact({
      id: 'parent',
      head: [],
      direct: true,
      manifestFiles: manifest,
    })
    const child = artifact({
      id: 'child',
      head: [],
      direct: false,
      manifestFiles: manifest,
      topLevelAncestors: ['parent'],
      alerts: [{ key: 'finding', type: 'criticalCVE', action: 'warn' }],
    })
    const report = mapDiffScanToReport({
      ok: true,
      data: diffData({
        added: [child],
        updated: [],
        removed: [],
        replaced: [],
        unchanged: [parent],
      }),
    })
    expect(report.new_alerts[0]).toMatchObject({
      direct: false,
      manifest_files: manifest,
      introduced_by: [['npm/@example/widget@1.2.3', 'package.json']],
    })
  })

  it('does not use current manifests for an updated ancestor of a removed alert', () => {
    const parent = artifact({ id: 'parent' })
    const removed = artifact({
      id: 'child',
      base: [{ direct: false, topLevelAncestors: ['parent'] }],
      head: [],
      alerts: [{ key: 'removed', type: 'criticalCVE', action: 'warn' }],
    })
    const report = mapDiffScanToReport({
      ok: true,
      data: diffData({
        added: [],
        updated: [parent],
        removed: [removed],
        replaced: [],
        unchanged: [],
      }),
    })
    expect(report.removed_alerts[0]).toMatchObject({ introduced_by: [] })
  })

  it('keeps removed finding attribution when its direct packages remain', () => {
    const first = artifact({ id: 'first', name: 'first' })
    const second = artifact({ id: 'second', name: 'second' })
    const removed = artifact({
      id: 'child',
      base: [{ direct: false, topLevelAncestors: ['first', 'second'] }],
      head: [],
      alerts: [{ key: 'removed', type: 'criticalCVE', action: 'warn' }],
    })
    const report = mapDiffScanToReport({
      ok: true,
      data: diffData({
        added: [],
        updated: [],
        removed: [removed],
        replaced: [],
        unchanged: [first, second],
      }),
    })
    expect(report.removed_alerts).toEqual([
      expect.objectContaining({
        key: 'removed',
        introduced_by: [
          ['npm/@example/first@1.2.3', 'package.json'],
          ['npm/@example/second@1.2.3', 'package.json'],
        ],
        manifests: 'package.json',
      }),
    ])
  })

  it('keeps findings for unidentified packages without inventing package links', () => {
    const item = artifact({
      type: null,
      author: [],
      alerts: [{ key: 'alert-1', type: 'example', action: 'error' }],
    })
    const report = mapDiffScanToReport(
      {
        ok: true,
        data: diffData({
          added: [item],
          updated: [],
          removed: [],
          unchanged: [],
          replaced: [],
        }),
      },
      { strictBlocking: true },
    )
    expect(report.new_packages).toEqual([
      expect.objectContaining({ purl: null, url: null, author_url: null }),
    ])
    expect(report.new_alerts).toEqual([
      expect.objectContaining({ key: 'alert-1', purl: null, url: null }),
    ])
  })

  it.each(['javascript:alert(1)', 'https://:@reports.example.org/finding'])(
    'uses the package link when a finding link is unsafe (%s)',
    url => {
      const data = diffData({
        added: [
          artifact({
            alerts: [{ key: 'finding', type: 'envVars', action: 'warn', url }],
          }),
        ],
        updated: [],
        removed: [],
        replaced: [],
        unchanged: [],
      })
      const [finding] = availableDiffAlerts(data.diff_scan, false, 'alert')
      expect(finding?.url).toBe(
        'https://socket.dev/npm/package/@example/widget/overview/1.2.3',
      )
    },
  )

  it('keeps a finding link separate from the package and alert links', () => {
    const url = 'https://reports.example.org/finding?view=one#details'
    const item = artifact({
      alerts: [{ key: 'finding', type: 'odd/type?#', action: 'warn', url }],
    })
    const data = diffData({
      added: [item],
      updated: [],
      removed: [],
      replaced: [],
      unchanged: [],
    })
    const links = {
      purl: 'npm/%40example/widget@1.2.3',
      package_url:
        'https://socket.dev/npm/package/@example/widget/overview/1.2.3',
      info_url: 'https://socket.dev/alerts/odd%2Ftype%3F%23',
    }
    expect(
      availableDiffAlerts(data.diff_scan, false, 'alert')[0],
    ).toMatchObject({ ...links, url })
    expect(mapDiffScanToReport({ ok: true, data }).new_alerts[0]).toMatchObject(
      { ...links, url: links.package_url },
    )
  })

  it.each([
    [
      { type: 'maven', namespace: 'com.one' },
      'https://socket.dev/maven/package/com.one:widget/overview/1.2.3',
    ],
    [
      {
        type: 'golang',
        namespace: 'example.org/team',
        version: 'v1.2.3+incompatible',
      },
      'https://socket.dev/golang/package/example.org/team/widget?section=overview&version=v1.2.3%2Bincompatible',
    ],
    [
      { namespace: '/@example/' },
      'https://socket.dev/npm/package/@example/widget/overview/1.2.3',
    ],
    [
      { type: 'golang', name: 'example.org/team/widget', namespace: undefined },
      'https://socket.dev/golang/package/example.org/team/widget?section=overview&version=1.2.3',
    ],
    [{ namespace: 'a//b' }, null],
    [
      { name: 'widget?#' },
      'https://socket.dev/npm/package/@example/widget%3F%23/overview/1.2.3',
    ],
    [{ name: '..' }, null],
    [{ version: '' }, null],
    [{ namespace: '../scope' }, null],
  ])(
    'builds a package link only for a usable identity %j',
    (overrides, expected) => {
      const item = artifact({
        ...overrides,
        alerts: [{ key: 'finding', type: '', action: 'warn' }],
      })
      expect(mapFullScanAlerts([item] as never)[0]).toMatchObject({
        package_url: expected,
        info_url: null,
      })
    },
  )

  it('maps full scan findings and skips artifacts without alerts', () => {
    const alerts = mapFullScanAlerts([
      artifact({ alerts: undefined }),
      artifact({
        direct: true,
        alerts: [{ key: 'found', type: 'envVars', action: 'warn' }],
      }),
    ] as never)
    expect(alerts).toEqual([
      expect.objectContaining({
        key: 'found',
        info_url: 'https://socket.dev/alerts/envVars',
        package_url:
          'https://socket.dev/npm/package/@example/widget/overview/1.2.3',
        direct: true,
        warn: true,
        purl: 'npm/%40example/widget@1.2.3',
      }),
    ])
  })

  it('maps package changes, findings, IDs and URLs to the scan report', () => {
    const data = diffData({
      added: [
        artifact({
          alerts: [
            {
              action: 'error',
              category: 'vulnerability',
              end: 4,
              file: 'package.json',
              key: 'alert-added',
              props: { cveId: 'CVE-2026-1234', ghsaId: 'GHSA-1234' },
              severity: 'high',
              start: 1,
              type: 'criticalCVE',
            },
            {
              action: 'ignore',
              key: 'capability-alert',
              type: 'envVars',
            },
          ],
        }),
        artifact({
          id: 'transitive',
          name: 'transitive-only',
          head: [{ direct: false }],
        }),
      ],
      updated: [
        artifact({
          id: 'artifact-updated',
          name: 'updated-widget',
          diffType: 'updated',
          alerts: [
            {
              action: 'warn',
              key: 'alert-updated',
              props: {},
              type: 'socketDeprecatedPackage',
            },
          ],
        }),
      ],
      removed: [
        artifact({
          id: 'artifact-removed',
          name: 'removed-widget',
          diffType: 'removed',
          head: [],
          base: [{ direct: true, manifestFiles: manifest }],
          alerts: [
            {
              action: 'ignore',
              key: 'alert-removed',
              type: 'removedFinding',
            },
          ],
        }),
      ],
      replaced: [
        artifact({
          id: 'artifact-replaced',
          name: 'replaced-widget',
          diffType: 'replaced',
          head: [],
          base: [{ direct: true, manifestFiles: manifest }],
          alerts: [
            { action: 'error', key: 'alert-replaced', type: 'replacedFinding' },
          ],
        }),
      ],
      unchanged: [
        artifact({
          id: 'artifact-stable',
          name: 'stable-widget',
          alerts: [
            {
              action: 'error',
              key: 'alert-unchanged',
              props: { cveId: 'CVE-2026-9999' },
              type: 'criticalCVE',
            },
          ],
        }),
      ],
    })

    const report = mapDiffScanToReport(
      { ok: true, data },
      {
        branch: 'feature',
        commitSha: 'head-commit',
        legalMode: false,
        repo: 'owner/repo',
        strictBlocking: true,
      },
    )
    const parsed = JSON.parse(JSON.stringify(report)) as typeof report
    expect(parsed.schema_version).toBe('1')
    expect(parsed.comparison_status).toBe('complete')
    expect(parsed.decision).toBe('fail')
    expect(parsed.scan_failed).toBe(true)
    expect(parsed).toMatchObject({
      full_scan_id: 'head-id',
      base_scan_id: 'base-id',
      head_scan_id: 'head-id',
      diff_scan_id: 'diff-id',
      diff_url: 'https://socket.dev/dashboard/org/acme/diff/base-id/head-id',
      report_url: 'https://socket.dev/dashboard/org/acme/sbom/head-id',
      repo: 'acme',
      branch: 'api-branch',
      commit_sha: 'api-commit',
      legal_mode: false,
    })
    expect(parsed.new_alerts.map(alert => alert.key).sort()).toEqual([
      'alert-added',
      'alert-unchanged',
      'alert-updated',
    ])
    expect(
      parsed.new_alerts.find(alert => alert.key === 'alert-added'),
    ).toMatchObject({
      pkg_type: 'npm',
      pkg_name: 'widget',
      pkg_version: '1.2.3',
      pkg_id: 'artifact-1',
      type: 'criticalCVE',
      severity: 'high',
      action: 'error',
      error: true,
      warn: false,
      purl: 'npm/%40example/widget@1.2.3',
      direct: true,
      manifest_files: manifest,
    })
    expect(parsed.removed_alerts).toEqual([
      expect.objectContaining({ key: 'alert-removed', ignore: true }),
      expect.objectContaining({
        key: 'alert-replaced',
        error: true,
        direct: true,
        manifest_files: manifest,
      }),
    ])
    expect(parsed.new_packages).toHaveLength(1)
    expect(parsed.new_packages[0]).toMatchObject({
      id: 'artifact-1',
      name: 'widget',
      direct: true,
      introduced_by: [['direct', 'package.json']],
      capabilities: ['Environment Variables'],
      is_new: false,
    })
    expect(parsed.updated_packages[0]?.id).toBe('artifact-updated')
    expect(parsed.removed_packages[0]?.id).toBe('artifact-removed')
    expect(parsed.replaced_packages[0]?.id).toBe('artifact-replaced')
    expect(report.new_packages).toHaveLength(1)
  })

  it('returns empty lists for a completed clean comparison', () => {
    const report = mapDiffScanToReport({
      ok: true,
      data: diffData(),
    })
    expect(report).toMatchObject({
      comparison_status: 'complete',
      decision: 'pass',
      scan_failed: false,
      new_alerts: [],
      unchanged_alerts: [],
      removed_alerts: [],
      new_packages: [],
      updated_packages: [],
      removed_packages: [],
      replaced_packages: [],
    })
  })

  it('keeps strict-only findings in new_alerts and scan_failed', () => {
    const report = mapDiffScanToReport(
      {
        ok: true,
        data: diffData({
          added: [],
          updated: [],
          removed: [],
          replaced: [],
          unchanged: [
            artifact({
              alerts: [
                {
                  action: 'error',
                  key: 'unchanged-error',
                  props: { cveId: 'CVE-1' },
                  type: 'criticalCVE',
                },
              ],
            }),
          ],
        }),
      },
      { strictBlocking: true },
    )
    expect(report.decision).toBe('fail')
    expect(report.scan_failed).toBe(true)
    expect(report.new_alerts.map(alert => alert.key)).toEqual([
      'unchanged-error',
    ])
  })

  it('retains the blocking copy of a finding when strict mode merges reports', () => {
    const finding = { type: 'criticalCVE', props: { cveId: 'CVE-2030-0001' } }
    const result = mapDiffScanToReport(
      {
        ok: true,
        data: diffData({
          added: [
            artifact({
              alerts: [{ ...finding, key: 'warning', action: 'warn' }],
            }),
          ],
          updated: [],
          removed: [],
          replaced: [],
          unchanged: [
            artifact({
              alerts: [{ ...finding, key: 'blocking', action: 'error' }],
            }),
          ],
        }),
      },
      { strictBlocking: true },
    )

    expect(result.decision).toBe('fail')
    expect(result.new_alerts).toEqual([
      expect.objectContaining({ key: 'blocking', error: true }),
    ])
  })

  it('marks omitted unchanged artifacts as incomplete instead of passing', () => {
    const data = diffData({
      added: [],
      updated: [],
      removed: [],
      replaced: [],
      unchanged: null as never,
    })
    expect(
      mapDiffScanToReport({ ok: true, data }, { strictBlocking: true }),
    ).toMatchObject({
      comparison_status: 'incomplete',
      decision: 'unknown',
      incomplete_fields: ['diff_scan.artifacts.unchanged'],
      new_alerts: [],
    })
  })

  it('honors the server incomplete marker even when all diff data is present', () => {
    const data = diffData()
    data.diff_scan.incomplete = true
    expect(mapDiffScanToReport({ ok: true, data })).toMatchObject({
      comparison_status: 'incomplete',
      decision: 'unknown',
      incomplete_fields: ['diff_scan.incomplete'],
      full_scan_id: 'head-id',
      diff_scan_id: 'diff-id',
    })
  })

  it('uses explicit no-comparison and failure states', () => {
    expect(createSkippedDiffReport()).toMatchObject({
      comparison_status: 'skipped',
      old_scan_id: null,
      old_scan_url: null,
      new_scan_id: null,
      new_scan_url: null,
      decision: 'not-evaluated',
      scan_failed: false,
      diff_scan_id: null,
      new_alerts: [],
      new_packages: [],
    })
    expect(
      mapDiffScanToReport({
        ok: false,
        message: 'request failed',
        cause: 'timeout',
      }),
    ).toMatchObject({
      comparison_status: 'incomplete',
      decision: 'unknown',
      error: { message: 'request failed', cause: 'timeout' },
    })
  })
})
