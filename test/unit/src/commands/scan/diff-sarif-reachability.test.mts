import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it } from 'vitest'

import { loadDiffSarifReachability } from '../../../../../src/commands/scan/diff-sarif-reachability.mts'

it('matches both advisory IDs for the same reachable package version', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diff-sarif-facts-'))
  const file = path.join(dir, 'reach.json')
  try {
    await fs.writeFile(
      file,
      JSON.stringify({
        components: [
          {
            type: 'npm',
            name: 'demo',
            version: '1.0.0',
            vulnerabilities: [
              { ghsaId: 'ghsa-0000-0000-0000' },
              { cveId: 'CVE-2030-0002' },
            ],
            reachability: [
              {
                ghsa_id: 'GHSA-0000-0000-0000',
                cve_id: 'CVE-2030-0001',
                reachability: [{ type: 'reachable' }],
              },
              {
                cve_id: 'CVE-2030-0002',
                reachability: [{ type: 'unreachable' }],
              },
            ],
          },
        ],
      }),
    )
    const include = await loadDiffSarifReachability(file)
    const alert = (purl: string, props: Record<string, unknown>) => ({
      purl,
      props,
      error: false,
    })

    expect(include(alert('npm/demo@1.0.0', { cveId: 'cve-2030-0001' }))).toBe(
      true,
    )
    expect(
      include(alert('npm/demo@1.0.0', { ghsaId: 'GHSA-0000-0000-0000' })),
    ).toBe(true)
    expect(include(alert('npm/demo@2.0.0', { cveId: 'CVE-2030-0001' }))).toBe(
      false,
    )
    expect(include(alert('npm/demo@1.0.0', { cveId: 'CVE-2030-0002' }))).toBe(
      false,
    )
    await expect(
      loadDiffSarifReachability(path.join(dir, 'missing.json')),
    ).rejects.toThrow('Check the file path')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
