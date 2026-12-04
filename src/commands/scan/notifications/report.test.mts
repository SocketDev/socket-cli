import { describe, expect, it } from 'vitest'

import { createDiffNotificationReport } from './report.mts'

describe('notification reachability', () => {
  it('attaches reachable, potentially reachable, and unreachable states by package and advisory', () => {
    const report = createDiffNotificationReport(
      {
        new_alerts: [
          ['left-pad', 'GHSA-AAAA', 'npm/left-pad@1.0.0'],
          ['maybe-lib', 'GHSA-BBBB', 'pkg:npm/maybe-lib@2.0.0'],
          ['old-lib', 'CVE-2024-0001', 'pkg:npm/old-lib@3.0.0'],
        ].map(([pkg, advisoryId, purl]) => ({
          pkg_name: pkg,
          pkg_type: 'npm',
          pkg_version: '1.0.0',
          type: 'cve',
          severity: 'high',
          action: 'error',
          purl,
          props: { ghsaId: advisoryId },
          introduced_by: [],
          manifests: 'package-lock.json',
          url: null,
        })),
        decision: 'fail',
        head_scan_id: 'head',
        diff_scan_id: 'diff',
        diff_url: 'https://socket.dev/report',
        repo: 'api',
        branch: 'feature',
      } as never,
      {
        repository: 'api',
        branch: 'feature',
        decision: 'fail',
        reachabilityEnabled: true,
        reachabilityFacts: {
          components: [
            {
              type: 'npm',
              name: 'left-pad',
              version: '1.0.0',
              vulnerabilities: [{ ghsaId: 'GHSA-AAAA' }],
              reachability: [
                {
                  ghsa_id: 'GHSA-AAAA',
                  reachability: [
                    {
                      type: 'not_applicable',
                    },
                    { type: 'unreachable' },
                    {
                      type: 'reachable',
                      matches: [
                        [
                          {
                            package: 'app',
                            sourceLocation: {
                              filename: 'src/index.js',
                              start: { line: 7 },
                            },
                          },
                          { package: 'left-pad' },
                        ],
                      ],
                    },
                  ],
                },
              ],
            },
            {
              type: 'npm',
              name: 'maybe-lib',
              version: '2.0.0',
              vulnerabilities: [
                {
                  ghsaId: 'GHSA-BBBB',
                  reachabilityData: { undeterminableReachability: true },
                },
              ],
              reachability: [],
            },
            {
              type: 'npm',
              name: 'old-lib',
              version: '3.0.0',
              vulnerabilities: [{ cveId: 'CVE-2024-0001' }],
              reachability: [
                {
                  cve_id: 'CVE-2024-0001',
                  reachability: [{ type: 'unreachable' }],
                },
              ],
            },
          ],
        },
      },
    )

    expect(report.findings.map(finding => finding.reachability)).toEqual([
      'reachable',
      'potentially reachable',
      'unreachable',
    ])
    expect(report.findings[0]?.reachabilityTrace).toContain('src/index.js:7')
    expect(report.reachabilityFindings).toEqual([])
    expect(report.scanUrl).toBe('https://socket.dev/report')
  })

  it('keeps missing or malformed facts unclassified instead of confirming reachability', () => {
    const report = createDiffNotificationReport(
      {
        new_alerts: [
          {
            pkg_name: 'left-pad',
            pkg_type: 'npm',
            pkg_version: '1.0.0',
            type: 'cve',
            severity: 'high',
            action: 'error',
            purl: 'pkg:npm/left-pad@1.0.0',
            props: { ghsaId: 'GHSA-AAAA' },
            introduced_by: [],
            manifests: '',
            url: null,
          },
        ],
        decision: 'fail',
        head_scan_id: 'head',
        diff_scan_id: 'diff',
      } as never,
      {
        decision: 'fail',
        reachabilityEnabled: true,
        reachabilityFacts: { components: 'invalid' },
      },
    )

    expect(report.findings[0]?.reachability).toBe('unclassified')
  })

  it('creates facts-only findings when no matching diff alert exists and keeps CVEs distinct', () => {
    const report = createDiffNotificationReport(
      {
        new_alerts: [],
        decision: 'pass',
        head_scan_id: 'head',
        diff_scan_id: 'diff',
        diff_url: 'https://socket.dev/report',
      } as never,
      {
        decision: 'pass',
        reachabilityEnabled: true,
        reachabilityFacts: {
          components: [
            {
              type: 'npm',
              name: 'shared-package',
              version: '1.0.0',
              vulnerabilities: [
                { ghsaId: 'GHSA-REACH', severity: 'medium' },
                { cveId: 'CVE-2025-0001', severity: 'high' },
              ],
              reachability: [
                {
                  ghsa_id: 'GHSA-REACH',
                  reachability: [{ type: 'reachable' }],
                },
                {
                  cve_id: 'CVE-2025-0001',
                  reachability: [{ type: 'unreachable' }],
                },
              ],
            },
          ],
        },
      },
    )

    expect(report.findings).toEqual([])
    expect(
      report.reachabilityFindings?.map(finding => [
        finding.advisoryId,
        finding.reachability,
        finding.severity,
      ]),
    ).toEqual([
      ['GHSA-REACH', 'reachable', 'critical'],
      ['CVE-2025-0001', 'unreachable', 'low'],
    ])
    expect(report.reachabilitySummary).toContain('2 reachability findings')
  })
})
