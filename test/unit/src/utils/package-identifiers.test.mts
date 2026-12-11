import { describe, expect, it, vi } from 'vitest'

import {
  getRequirements,
  getRequirementsKey,
} from '../../../../src/utils/requirements.mts'
import {
  idToNpmPurl,
  idToPurl,
  resolvePackageVersion,
} from '../../../../src/utils/spec.mts'

describe('package identifier helpers', () => {
  it('builds package URLs with the requested ecosystem and package id', () => {
    expect(idToNpmPurl('@scope/package')).toBe('pkg:npm/@scope/package')
    expect(idToPurl('group:artifact', 'maven')).toBe('pkg:maven/group:artifact')
  })

  it('normalizes valid package versions and ignores invalid or absent versions', () => {
    expect(
      resolvePackageVersion({ type: 'npm', name: 'pkg', version: 'v1.2.3' }),
    ).toBe('1.2.3')
    expect(
      resolvePackageVersion({ type: 'maven', name: 'pkg', version: 'release' }),
    ).toBe('')
    expect(resolvePackageVersion({ type: 'npm', name: 'pkg' })).toBe('')
  })

  it('converts Socket command paths to requirements keys', () => {
    expect(getRequirementsKey('socket:scan --json')).toBe('scan:--json')
    expect(getRequirementsKey('socket fix --all')).toBe('fix:--all')
    expect(getRequirementsKey('socket deps')).toBe('organization:dependencies')
    expect(getRequirementsKey('socket org:deps')).toBe(
      'organization:dependencies',
    )
    expect(getRequirementsKey('socket org policy:license')).toBe(
      'organization:policy:license',
    )
  })

  it('loads and reuses the requirements configuration', async () => {
    vi.resetModules()
    const { getRequirements: loadRequirements } = await import(
      '../../../../src/utils/requirements.mts'
    )
    const first = loadRequirements()

    expect(first).toBeDefined()
    expect(loadRequirements()).toBe(first)
  })
})
