import { PassThrough } from 'node:stream'

import { describe, expect, it } from 'vitest'

import {
  addArtifactToAlertsMap,
  alertSeverityComparator,
  alertsHaveBlocked,
  alertsHaveSeverity,
  getAlertSeverityOrder,
  getAlertsSeverityOrder,
  getCveInfoFromAlertsMap,
  getSeverityLabel,
  logAlertsMap,
} from '../../../../src/utils/socket-package-alert.mts'

import type {
  CompactSocketArtifact,
  CompactSocketArtifactAlert,
} from '../../../../src/utils/alert/artifact.mts'
import type { SocketPackageAlert } from '../../../../src/utils/socket-package-alert.mts'

function makeAlert(
  overrides: Partial<CompactSocketArtifactAlert> = {},
): CompactSocketArtifactAlert {
  return {
    action: 'warn',
    key: 'issue-1',
    severity: 'high',
    type: 'supplyChainRisk',
    ...overrides,
  } as CompactSocketArtifactAlert
}

function makeArtifact(
  alerts: CompactSocketArtifactAlert[],
  overrides: Partial<CompactSocketArtifact> = {},
): CompactSocketArtifact {
  return {
    name: 'widget',
    version: '1.2.3',
    type: 'npm',
    alerts,
    ...overrides,
  } as CompactSocketArtifact
}

function makePackageAlert(
  overrides: Partial<SocketPackageAlert> = {},
): SocketPackageAlert {
  const raw = makeAlert(overrides.raw)
  return {
    name: 'widget',
    version: '1.2.3',
    key: raw.key,
    type: raw.type,
    blocked: false,
    critical: false,
    ecosystem: 'npm',
    fixable: false,
    raw,
    upgradable: false,
    ...overrides,
  }
}

function captureAlerts(
  alerts: Array<[string, SocketPackageAlert[]]>,
  options: { hideAt?: 'critical' | 'high' | 'middle' | 'low' | 'none' } = {},
): Promise<string> {
  const output = new PassThrough()
  const chunks: Buffer[] = []
  output.on('data', chunk => chunks.push(Buffer.from(chunk)))
  logAlertsMap(new Map(alerts), { ...options, output })
  output.end()
  return new Promise(resolve =>
    output.on('end', () => resolve(Buffer.concat(chunks).toString())),
  )
}

describe('Socket package alerts', () => {
  it('ignores incomplete artifacts and artifacts without alerts', async () => {
    const existing = new Map<string, SocketPackageAlert[]>()
    existing.set('keep', [makePackageAlert()])

    await expect(
      addArtifactToAlertsMap(makeArtifact([]), existing),
    ).resolves.toBe(existing)
    await expect(
      addArtifactToAlertsMap(
        makeArtifact([makeAlert()], { version: '' }),
        existing,
      ),
    ).resolves.toBe(existing)
    expect(existing.size).toBe(1)
  })

  it('applies configured filters and issue rules while marking block, fix, and upgrade state', async () => {
    const alerts = [
      makeAlert({ key: 'blocked', type: 'blockIssue', action: 'error' }),
      makeAlert({ key: 'critical', severity: 'critical' }),
      makeAlert({
        key: 'cve',
        type: 'criticalCVE',
        fix: { type: 'cve' },
        props: { firstPatchedVersionIdentifier: '1.2.4' },
      }),
      makeAlert({
        key: 'upgrade',
        type: 'socketUpgradeAvailable',
        fix: { type: 'upgrade' },
      }),
      makeAlert({ key: 'ignored', action: 'ignore' }),
      makeAlert({ key: 'disabled', type: 'disabledIssue' }),
    ]
    const result = await addArtifactToAlertsMap(
      makeArtifact(alerts, { namespace: '@scope' }),
      new Map(),
      {
        filter: {
          blocked: true,
          critical: true,
          cve: true,
          fixable: true,
          upgradable: true,
        },
        overrides: { '@scope/widget': '1.3.0' },
        socketYml: {
          issueRules: { ignored: true, disabledIssue: false },
        } as never,
      },
    )

    expect([...result.keys()]).toEqual(['pkg:npm/@scope/widget@1.2.3'])
    expect(result.get('pkg:npm/@scope/widget@1.2.3')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'blocked',
          blocked: true,
          fixable: false,
        }),
        expect.objectContaining({ key: 'critical', critical: true }),
        expect.objectContaining({ key: 'cve', fixable: true }),
        expect.objectContaining({
          key: 'upgrade',
          fixable: true,
          upgradable: false,
        }),
      ]),
    )
    expect(result.get('pkg:npm/@scope/widget@1.2.3')).toHaveLength(4)
  })

  it('consolidates CVE alerts by patched major, upgrades by package major, and keeps unfixable alerts', async () => {
    const alerts = [
      makeAlert({
        key: 'patch-1',
        type: 'cve',
        severity: 'low',
        fix: { type: 'cve' },
        props: { firstPatchedVersionIdentifier: '1.4.0' },
      }),
      makeAlert({
        key: 'patch-2',
        type: 'cve',
        severity: 'critical',
        fix: { type: 'cve' },
        props: { firstPatchedVersionIdentifier: '1.9.0' },
      }),
      makeAlert({
        key: 'upgrade-1',
        type: 'socketUpgradeAvailable',
        fix: { type: 'upgrade' },
      }),
      makeAlert({
        key: 'upgrade-2',
        type: 'socketUpgradeAvailable',
        fix: { type: 'upgrade' },
      }),
      makeAlert({ key: 'unfixable', type: 'supplyChainRisk' }),
      makeAlert({
        key: 'invalid-cve',
        type: 'cve',
        fix: { type: 'cve' },
        props: {},
      }),
    ]
    const result = await addArtifactToAlertsMap(
      makeArtifact(alerts),
      new Map(),
      {
        consolidate: true,
        filter: {
          blocked: true,
          critical: true,
          cve: true,
          fixable: true,
          upgradable: true,
        },
      },
    )

    expect([...result.values()][0]?.map(alert => alert.key)).toEqual([
      'patch-2',
      'upgrade-1',
      'invalid-cve',
    ])
    const unfixable = await addArtifactToAlertsMap(
      makeArtifact([
        makeAlert({
          key: 'unfixable',
          type: 'supplyChainRisk',
          severity: 'critical',
        }),
      ]),
      new Map(),
      {
        consolidate: true,
        filter: { blocked: false, critical: true, cve: false },
      },
    )
    expect([...unfixable.values()][0]?.map(alert => alert.key)).toEqual([
      'unfixable',
    ])
  })

  it('extracts normalized CVE ranges and omits invalid PURLs, fixes, ranges, and suppressed packages', () => {
    const cve = makePackageAlert({
      raw: makeAlert({
        key: 'cve-1',
        type: 'cve',
        fix: { type: 'cve' },
        props: {
          firstPatchedVersionIdentifier: '2.0.0',
          vulnerableVersionRange: '>= 1.0.0, < 2.0.0; >= 3.0.0',
        },
      }),
    })
    const noFix = makePackageAlert({ raw: makeAlert({ key: 'risk' }) })
    const invalidRange = makePackageAlert({
      raw: makeAlert({
        key: 'invalid-range',
        type: 'cve',
        fix: { type: 'cve' },
        props: {
          firstPatchedVersionIdentifier: '2.0.0',
          vulnerableVersionRange: 'not a range',
        },
      }),
    })
    const alerts = new Map([
      ['pkg:npm/widget@1.2.3', [cve, noFix]],
      ['not-a-purl', [cve]],
      ['pkg:npm/other@1.0.0', [invalidRange]],
    ])

    const info = getCveInfoFromAlertsMap(alerts)
    expect(info?.get('pkg:npm/widget')?.get('cve-1')).toEqual({
      firstPatchedVersionIdentifier: '2.0.0',
      vulnerableVersionRange: '>=1.0.0 <2.0.0||>=3.0.0',
    })
    const registryCve = makePackageAlert({
      name: 'abab',
      raw: makeAlert({
        key: 'registry-cve',
        type: 'cve',
        fix: { type: 'cve' },
        props: {
          firstPatchedVersionIdentifier: '2.0.0',
          vulnerableVersionRange: '<2.0.0',
        },
      }),
    })
    expect(
      getCveInfoFromAlertsMap(
        new Map([['pkg:npm/abab@1.2.3', [registryCve]]]),
        { filter: { upgradable: false } },
      ),
    ).toBeNull()
  })

  it('orders severity and detects blocked or matching alerts', () => {
    const critical = makePackageAlert({
      raw: makeAlert({ severity: 'critical' }),
      critical: true,
    })
    const high = makePackageAlert({ raw: makeAlert({ severity: 'high' }) })
    const blocked = makePackageAlert({ blocked: true })

    expect(getAlertSeverityOrder(critical)).toBe(0)
    expect(getAlertSeverityOrder(high)).toBe(1)
    expect(alertSeverityComparator(critical, high)).toBeLessThan(0)
    expect(alertsHaveBlocked([high, blocked])).toBe(true)
    expect(alertsHaveSeverity([high, critical], 'critical')).toBe(true)
    expect(getAlertsSeverityOrder([high])).toBe(1)
    expect(getAlertsSeverityOrder([blocked, critical])).toBe(0)
    expect(getSeverityLabel('middle')).toBe('moderate')
  })

  it('renders visible and hidden package risks with the selected threshold', async () => {
    const critical = makePackageAlert({
      name: 'critical',
      raw: makeAlert({ severity: 'critical' }),
      critical: true,
    })
    const low = makePackageAlert({
      name: 'low',
      raw: makeAlert({ severity: 'low' }),
    })
    const middle = makePackageAlert({
      name: 'middle',
      raw: makeAlert({ severity: 'middle' }),
    })
    const blocked = makePackageAlert({
      name: 'blocked',
      blocked: true,
      raw: makeAlert({
        action: 'error',
        severity: 'low',
        fix: { type: 'upgrade' },
      }),
    })
    const other = makePackageAlert({
      name: 'other',
      raw: makeAlert({ type: 'unknownRisk', severity: 'high' }),
    })
    const text = await captureAlerts(
      [
        ['pkg:npm/critical@1.0.0', [critical]],
        ['pkg:npm/low@1.0.0', [low]],
        ['pkg:npm/middle@1.0.0', [middle]],
        ['pkg:npm/blocked@1.0.0', [blocked]],
        ['pkg:npm/other@1.0.0', [other]],
      ],
      { hideAt: 'high' },
    )

    expect(text).toContain('critical@1.0.0')
    expect(text).toContain('blocked@1.0.0')
    expect(text).toContain('unknownRisk')
    expect(text).toContain('Packages with hidden alerts')
    expect(text).toContain('moderate')
  })

  it('shows one hidden alert beside a visible package and summarizes packages below the fold', async () => {
    const packageWithVisibleAndHidden = [
      makePackageAlert({
        name: 'mixed',
        raw: makeAlert({ key: 'visible', severity: 'critical' }),
        critical: true,
      }),
      makePackageAlert({
        name: 'mixed',
        raw: makeAlert({ key: 'hidden', severity: 'low' }),
      }),
      makePackageAlert({
        name: 'mixed',
        raw: makeAlert({ key: 'hidden-middle', severity: 'middle' }),
      }),
    ]
    const hiddenOnly = (name: string, severity: 'high' | 'middle' | 'low') =>
      [
        makePackageAlert({ name, raw: makeAlert({ severity }) }),
      ] as SocketPackageAlert[]
    const text = await captureAlerts(
      [
        ['pkg:npm/mixed@1.0.0', packageWithVisibleAndHidden],
        [
          'pkg:npm/critical-2@1.0.0',
          [
            makePackageAlert({
              name: 'critical-2',
              raw: makeAlert({ severity: 'critical' }),
            }),
          ],
        ],
        [
          'pkg:npm/critical-3@1.0.0',
          [
            makePackageAlert({
              name: 'critical-3',
              raw: makeAlert({ severity: 'critical' }),
            }),
          ],
        ],
        ['pkg:npm/hidden-1@1.0.0', hiddenOnly('hidden-1', 'low')],
        ['pkg:npm/hidden-2@1.0.0', hiddenOnly('hidden-2', 'middle')],
        ['pkg:npm/hidden-3@1.0.0', hiddenOnly('hidden-3', 'high')],
      ],
      { hideAt: 'middle' },
    )

    expect(text).toContain('Hidden alerts')
    expect(text).toContain('Packages with hidden alerts')
    expect(text).toContain('moderate')
  })
})

it('promotes the first hidden alert and counts the remaining risk severities', async () => {
  const alerts = ['critical', 'critical', 'high'].map(severity =>
    makePackageAlert({
      raw: makeAlert({ severity: severity as 'critical' | 'high' }),
    }),
  )
  const text = await captureAlerts([['pkg:npm/widget@1.2.3', alerts]], {
    hideAt: 'critical',
  })
  expect(text).toContain('+2 Hidden alerts')
  expect(text).toContain('1 critical; 1 high')
})

it('names the severity when one alert is hidden', async () => {
  const visible = makePackageAlert({ blocked: true })
  const hidden = makePackageAlert({ raw: makeAlert({ severity: 'low' }) })
  const text = await captureAlerts([
    ['pkg:npm/widget@1.2.3', [visible, hidden]],
  ])
  expect(text).toContain('+1 Hidden low risk alert')
})

it('preserves existing entries when all new alerts are disabled', async () => {
  const existing = new Map([['pkg:npm/kept@1.2.3', [makePackageAlert()]]])
  const artifact = makeArtifact([makeAlert({ action: 'ignore' })])

  await expect(addArtifactToAlertsMap(artifact, existing)).resolves.toBe(
    existing,
  )
  expect([...existing.keys()]).toEqual(['pkg:npm/kept@1.2.3'])
})

it('prints titling for a visible package after the above-the-fold list fills', async () => {
  const packages: Array<[string, SocketPackageAlert[]]> = [
    'first',
    'second',
    'third',
    'moderate-risk',
  ].map((name, index) => [
    `pkg:npm/${name}@1.2.3`,
    [
      makePackageAlert({
        name,
        raw: makeAlert({ severity: index === 3 ? 'middle' : 'critical' }),
      }),
    ],
  ])

  const text = await captureAlerts(packages, { hideAt: 'low' })
  expect(text).toContain('moderate-risk')
  expect(text).toContain('moderate')
  expect(text.indexOf('moderate-risk')).toBeGreaterThan(text.indexOf('third'))
})
