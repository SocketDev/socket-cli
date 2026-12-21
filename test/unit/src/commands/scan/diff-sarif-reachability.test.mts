import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, vi } from 'vitest'

import { loadDiffSarifReachability } from '../../../../../src/commands/scan/diff-sarif-reachability.mts'
import { selectReachabilityInstances } from '../../../../../src/commands/scan/reach-sarif.mts'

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
    expect(include(alert('', { cveId: 'CVE-2030-0001' }))).toBe(false)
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

it('keeps blocking findings when the default facts file is absent', async () => {
  const missing = Object.assign(new Error('missing facts'), { code: 'ENOENT' })
  const read = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(missing)
  try {
    const include = await loadDiffSarifReachability(undefined)
    const alert = { purl: 'pkg:npm/demo@1.0.0', props: {} }
    expect(include({ ...alert, error: true })).toBe(true)
    expect(include({ ...alert, error: false })).toBe(false)
  } finally {
    read.mockRestore()
  }
})

it.each([
  ['{', 'The file is not valid JSON.'],
  ['{"components":null}', 'components'],
])('rejects unusable reachability facts (%s)', async (content, reason) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diff-sarif-invalid-'))
  try {
    const facts = path.join(dir, 'facts.json')
    await fs.writeFile(facts, content)
    await expect(loadDiffSarifReachability(facts)).rejects.toThrow(reason)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

vi.mock(
  import('../../../../../src/commands/scan/reach-sarif.mts'),
  async original => {
    const api = await original()
    return {
      ...api,
      selectReachabilityInstances: vi.fn(api.selectReachabilityInstances),
    }
  },
)

it('preserves an unexpected error from reachability selection', async ({
  onTestFinished,
}) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diff-sarif-selection-'))
  onTestFinished(() => fs.rm(dir, { force: true, recursive: true }))
  const file = path.join(dir, 'facts.json')
  await fs.writeFile(file, '{"components":[]}')
  const failure = new Error('Example selection failure')
  vi.mocked(selectReachabilityInstances).mockImplementationOnce(() => {
    throw failure
  })
  await expect(loadDiffSarifReachability(file)).rejects.toBe(failure)
})
