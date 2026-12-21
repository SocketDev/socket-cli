import AjvCtor from 'ajv'
import addFormats from 'ajv-formats'
import { describe, expect, it } from 'vitest'

import { createGitLabDependencyReport } from '../../../../../src/commands/scan/gitlab-dependency-report.mts'
import gitLabSchema from '../../../../../test/fixtures/schemas/gitlab/dependency-scanning-report-v15.json' with {
  type: 'json',
}

import type { SocketArtifact } from '../../../../../src/utils/alert/artifact.mts'

const version = '1.2.3'
const timestamp = new Date('2026-01-02T03:04:05.000Z')

function artifact(severity: string, alertType = 'cve'): SocketArtifact {
  return {
    type: 'npm',
    name: 'left-pad',
    version: '1.3.0',
    purl: 'pkg:npm/left-pad@1.3.0',
    direct: true,
    manifestFiles: [{ file: 'package-lock.json' }],
    alerts: [
      {
        key: `${alertType}-${severity}`,
        type: alertType,
        severity,
        action: 'warn',
        props: { cveId: ['CVE-2024-0001'], ghsaId: 'GHSA-0000-0000-0000' },
        url: 'https://socket.dev/npm/package/left-pad/overview/1.3.0',
        title: `${severity} issue`,
        description: 'Finding description',
        suggestion: 'Upgrade to 2.0.0',
      },
    ],
  } as unknown as SocketArtifact
}

describe('GitLab Dependency Scanning report', () => {
  it('validates populated and empty reports against the pinned GitLab v15 schema', () => {
    const ajv = new AjvCtor({ allErrors: true, strict: false })
    addFormats(ajv)
    const validate = ajv.compile(gitLabSchema)
    const reports = [
      createGitLabDependencyReport([], version, timestamp),
      createGitLabDependencyReport(
        ['critical', 'high', 'medium', 'middle', 'low', 'other'].map(value =>
          artifact(value),
        ),
        version,
        timestamp,
      ),
    ]

    for (const report of reports) {
      expect(validate(report), JSON.stringify(validate.errors)).toBe(true)
    }
  })

  it('emits an empty v15 report with stable scan metadata', () => {
    expect(createGitLabDependencyReport([], version, timestamp)).toEqual({
      version: '15.0.0',
      scan: {
        analyzer: {
          id: 'socket-security',
          name: 'Socket Security',
          version,
          vendor: { name: 'Socket' },
        },
        scanner: {
          id: 'socket-cli',
          name: 'Socket CLI',
          version,
          vendor: { name: 'Socket' },
        },
        type: 'dependency_scanning',
        start_time: '2026-01-02T03:04:05',
        end_time: '2026-01-02T03:04:05',
        status: 'success',
      },
      vulnerabilities: [],
      dependency_files: [],
    })
  })

  it('maps supported severities, locations, identifiers, Socket links, and stable IDs', () => {
    const artifacts = [
      'critical',
      'high',
      'medium',
      'middle',
      'low',
      'other',
    ].map(value => artifact(value))
    const report = createGitLabDependencyReport(
      artifacts,
      version,
      timestamp,
    ) as {
      vulnerabilities: Array<Record<string, any>>
      dependency_files: Array<Record<string, any>>
    }
    expect(report.vulnerabilities.map(finding => finding.severity)).toEqual([
      'Critical',
      'High',
      'Medium',
      'Medium',
      'Low',
      'Unknown',
    ])
    expect(report.vulnerabilities[0]).toMatchObject({
      category: 'dependency_scanning',
      name: 'critical issue',
      message: 'left-pad@1.3.0: critical issue',
      description: 'Finding description',
      links: [
        { url: 'https://socket.dev/npm/package/left-pad/overview/1.3.0' },
      ],
      location: {
        file: 'package-lock.json',
        dependency: {
          package: { name: 'left-pad' },
          version: '1.3.0',
          direct: true,
        },
      },
      solution: 'Upgrade to 2.0.0',
    })
    expect(report.vulnerabilities[0]?.identifiers).toContainEqual({
      type: 'ghsa',
      name: 'GHSA-0000-0000-0000',
      value: 'GHSA-0000-0000-0000',
      url: 'https://github.com/advisories/GHSA-0000-0000-0000',
    })
    expect(report.vulnerabilities[0]?.id).toBe(
      '49c00d5f-ee98-56f6-bb66-f5e184fa9497',
    )
    expect(report.dependency_files).toEqual([
      {
        path: 'package-lock.json',
        package_manager: 'npm',
        dependencies: [
          {
            package: { name: 'left-pad' },
            version: '1.3.0',
          },
        ],
      },
    ])
  })

  it('deduplicates identical findings in the raw scan data', () => {
    const report = createGitLabDependencyReport(
      [artifact('high'), artifact('high')],
      version,
      timestamp,
    ) as {
      vulnerabilities: unknown[]
    }
    expect(report.vulnerabilities).toHaveLength(1)
  })

  it('keeps same-name packages in different namespaces as distinct findings', () => {
    const scopedArtifacts = ['@first', '@second'].map(namespace => ({
      ...artifact('high'),
      name: 'same',
      version: '1.0.0',
      namespace,
      purl: undefined,
    }))
    const report = createGitLabDependencyReport(
      scopedArtifacts,
      version,
      timestamp,
    ) as {
      vulnerabilities: Array<Record<string, any>>
    }
    expect(report.vulnerabilities.map(finding => finding.id)).toEqual([
      'c9c5b12a-04a6-581d-8676-5033e5feaa0d',
      '38cd0cfb-a713-5511-b577-7ee64e7096e8',
    ])
  })

  it('preserves alert and manifest identity, namespaces, and ecosystem mappings', () => {
    const alert = artifact('high').alerts?.[0]
    const reports = createGitLabDependencyReport(
      [
        {
          ...artifact('high'),
          namespace: '@scope',
          manifestFiles: [{ file: 'package-lock.json' }],
          alerts: [
            alert,
            { ...alert, key: 'second-alert', type: 'socketRisk' },
          ],
        },
        {
          ...artifact('high'),
          namespace: '@scope',
          manifestFiles: [{ file: 'other-lock.json' }],
        },
        {
          ...artifact('high'),
          type: 'golang',
          namespace: 'example.com/acme',
          name: 'widget',
          purl: 'pkg:golang/example.com/acme/widget@1.3.0',
          manifestFiles: [{ file: 'go.sum' }],
          alerts: [{ ...alert, url: undefined }],
        },
        {
          ...artifact('high'),
          type: 'maven',
          namespace: 'com.google.guava',
          name: 'guava',
          manifestFiles: [{ file: 'pom.xml' }],
        },
      ] as unknown as SocketArtifact[],
      version,
      timestamp,
    ) as {
      vulnerabilities: Array<Record<string, any>>
      dependency_files: Array<Record<string, any>>
    }

    expect(
      reports.vulnerabilities.find(
        finding => finding.location.file === 'go.sum',
      )?.links,
    ).toContainEqual({
      url: 'https://socket.dev/golang/package/example.com/acme/widget?section=overview&version=1.3.0',
    })
    expect(reports.vulnerabilities).toHaveLength(5)
    expect(
      reports.vulnerabilities.map(
        finding => finding.location.dependency.package.name,
      ),
    ).toEqual([
      '@scope/left-pad',
      '@scope/left-pad',
      '@scope/left-pad',
      'example.com/acme/widget',
      'com.google.guava:guava',
    ])
    expect(reports.dependency_files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'go.sum', package_manager: 'go' }),
        expect.objectContaining({ path: 'pom.xml', package_manager: 'maven' }),
      ]),
    )
    expect(
      reports.dependency_files.find(file => file.path === 'package-lock.json')
        ?.dependencies,
    ).toHaveLength(1)
  })

  it('uses top-level ancestor manifests before the artifact manifest and ignores alert files', () => {
    const transitive = {
      ...artifact('high'),
      id: 'transitive',
      topLevelAncestors: ['root'],
      manifestFiles: [{ file: 'node_modules/some-package/package.json' }],
      alerts: [
        {
          ...artifact('high').alerts?.[0],
          key: 'high-transitive',
          file: 'dist/bundle.js',
        },
      ],
    }
    const root = {
      type: 'npm',
      id: 'root',
      name: 'application',
      version: '1.0.0',
      manifestFiles: [{ file: 'package-lock.json' }],
    }
    const report = createGitLabDependencyReport(
      [transitive, root] as unknown as SocketArtifact[],
      version,
      timestamp,
    ) as { vulnerabilities: Array<Record<string, any>> }
    expect(report.vulnerabilities[0]?.location).toMatchObject({
      file: 'package-lock.json',
    })
  })

  it('drops blank identifiers and deduplicates advisory IDs without regard to case', () => {
    const sample = artifact('high')
    sample.alerts[0]!.props = {
      cveId: ['CVE-2024-0001', 'cve-2024-0001', ''],
      ghsaId: 'GHSA-0000-0000-0000',
    }

    const report = createGitLabDependencyReport(
      [sample],
      version,
      timestamp,
    ) as {
      vulnerabilities: Array<{
        identifiers: Array<{ type: string; value: string }>
      }>
    }

    expect(report.vulnerabilities[0]?.identifiers).toEqual([
      {
        type: 'socket_alert',
        name: 'Socket cve',
        value: 'cve',
        url: 'https://socket.dev/npm/package/left-pad/overview/1.3.0',
      },
      {
        type: 'cve',
        name: 'CVE-2024-0001',
        value: 'CVE-2024-0001',
        url: 'https://nvd.nist.gov/vuln/detail/CVE-2024-0001',
      },
      {
        type: 'ghsa',
        name: 'GHSA-0000-0000-0000',
        value: 'GHSA-0000-0000-0000',
        url: 'https://github.com/advisories/GHSA-0000-0000-0000',
      },
    ])
  })

  it('uses an artifact manifest or unknown when there is no ancestor manifest', () => {
    const withOwnManifest = {
      ...artifact('high'),
      id: 'with-manifest',
      topLevelAncestors: ['root-without-manifest'],
      manifestFiles: [{ file: 'pnpm-lock.yaml' }],
      alerts: [{ ...artifact('high').alerts?.[0], key: 'own-manifest' }],
    }
    const withoutManifest = {
      ...artifact('low'),
      id: 'without-manifest',
      alerts: [
        {
          ...artifact('low').alerts?.[0],
          key: 'no-manifest',
          file: 'dist/bundle.js',
        },
      ],
      manifestFiles: [],
    }
    const root = {
      type: 'npm',
      id: 'root-without-manifest',
      name: 'app',
      version: '1',
    }
    const report = createGitLabDependencyReport(
      [withOwnManifest, withoutManifest, root] as unknown as SocketArtifact[],
      version,
      timestamp,
    ) as { vulnerabilities: Array<Record<string, any>> }
    expect(
      report.vulnerabilities.map(finding => finding.location.file),
    ).toEqual(['pnpm-lock.yaml', 'unknown'])
  })
})
