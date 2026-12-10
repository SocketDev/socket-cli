import { describe, expect, it } from 'vitest'

import {
  type FossaPackage,
  buildFossaArtifacts,
} from '../../../../../src/commands/scan/fossa-compat.mts'
import {
  type PythonCompatibleAlert,
  createSkippedPythonDiffJson,
} from '../../../../../src/commands/scan/python-diff-json.mts'
import expected from '../../../../fixtures/scan/fossa/expected.json' with {
  type: 'json',
}

const pkg: FossaPackage = {
  id: 'pkg1',
  name: 'requests',
  version: '1.0',
  ecosystem: 'pypi',
  direct: true,
  url: 'https://socket.dev/pypi/package/requests',
  license: 'MIT',
  author: ['A'],
  licenseAttrib: [
    { attribText: 'Example copyright', attribData: [{ spdxExpr: 'MIT' }] },
  ],
}
const transitive: FossaPackage = {
  id: 'pkg2',
  name: 'urllib3',
  version: '2.0',
  ecosystem: 'pypi',
  direct: false,
  url: null,
  license: 'BSD-3-Clause',
  licenseAttrib: null,
  topLevelAncestors: ['pkg1'],
}
const issue: PythonCompatibleAlert = {
  pkg_id: 'pkg1',
  pkg_type: 'pypi',
  pkg_name: 'requests',
  pkg_version: '1.0',
  key: 'cve',
  type: 'highCVE',
  category: 'vulnerability',
  title: 'Example advisory',
  description: null,
  severity: 'high',
  url: 'https://socket.dev/alerts/example',
  ignore: false,
  error: true,
  warn: false,
  monitor: false,
  action: 'error',
  direct: true,
  file: null,
  start: null,
  end: null,
  suggestion: null,
  next_step_title: null,
  introduced_by: [],
  manifests: '',
  manifest_files: [],
  purl: null,
  props: {
    ghsaId: 'GHSA-example',
    cveId: ['CVE-2026-0001'],
    cvssScore: '8.2',
    firstPatchedVersionIdentifier: '1.1',
    cwes: ['CWE-20'],
    epssScore: 0,
    attackVector: 'NETWORK',
    references: ['https://example.com/advisory'],
    overview: 'An example finding',
  },
}
// Generated from socket-python-cli f0f06fa's fossa_compat.py for the inputs below.
describe('FOSSA output', () => {
  it('matches the Socket Python CLI analyze and attribution reports for a scan revision', () => {
    const quality = {
      ...issue,
      key: 'quality',
      type: 'outdatedDependency',
      category: 'quality',
      title: 'Outdated version',
      props: {},
      ignore: true,
    }
    const report = {
      ...createSkippedPythonDiffJson({ repo: 'demo', branch: 'main' }),
      full_scan_id: 'scan-1',
      report_url: 'https://socket.dev/report/test',
      new_alerts: [
        issue,
        {
          ...issue,
          key: 'license',
          type: 'licenseSpdxDisj',
          category: 'licensing',
          title: 'License conflict',
          props: {},
        },
      ],
      unchanged_alerts: [quality],
    }
    expect(buildFossaArtifacts(report, [pkg, transitive])).toEqual(expected)
    expect(
      buildFossaArtifacts(
        { ...report, new_alerts: [...report.new_alerts, quality] },
        [pkg, transitive],
      ),
    ).toEqual(expected)
  })
  it('preserves the ecosystem and usable license records for npm packages', () => {
    const result = buildFossaArtifacts(createSkippedPythonDiffJson(), [
      {
        ...pkg,
        ecosystem: 'npm',
        licenseAttrib: [
          null,
          { attribText: 'Copyright', attribData: [{ spdxExpr: 'MIT' }] },
        ],
      },
    ])
    expect(result.attribution.directDependencies).toMatchObject([
      { source: 'npm', licenses: [{ name: 'MIT', attribution: 'Copyright' }] },
    ])
  })
  it('joins a diff finding to enriched head details by its alert key', () => {
    const report = {
      ...createSkippedPythonDiffJson(),
      new_alerts: [{ ...issue, props: { cveId: 'CVE-2026-0001' } }],
      unchanged_alerts: [
        {
          ...issue,
          props: {
            cveId: 'CVE-2026-0001',
            ghsaId: 'GHSA-example',
            overview: 'Head scan details',
          },
        },
      ],
    }
    expect(
      buildFossaArtifacts(report, [pkg]).analyze.vulnerability,
    ).toMatchObject([
      {
        vulnId: 'GHSA-example',
        cve: 'CVE-2026-0001',
        details: 'Head scan details',
      },
    ])
  })
  it('keeps an empty revision usable to FOSSA consumers', () => {
    const empty = buildFossaArtifacts(createSkippedPythonDiffJson(), [])
    expect(empty.analyze).toMatchObject({
      project: {
        revision: 'unknown-revision',
        project: 'socket-default-repo',
        url: null,
      },
      vulnerability: [],
      licensing: [],
      quality: [],
    })
    expect(empty.attribution).toMatchObject({
      deepDependencies: [],
      directDependencies: [],
      licenses: {},
      copyrightsByLicense: {},
    })
  })
})
