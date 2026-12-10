import { readPnpmWorkspaceOverrides } from '../../../../../src/commands/optimize/package-managers/pnpm/overrides.mts'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

const mockFindUp = vi.hoisted(() => vi.fn())
vi.mock('../../../../../src/utils/fs.mts', () => ({ findUp: mockFindUp }))

import {
  getOverridesData,
  getOverridesDataBun,
  getOverridesDataNpm,
  getOverridesDataPnpm,
  getOverridesDataVlt,
  getOverridesDataYarn,
  getOverridesDataYarnClassic,
} from '../../../../../src/commands/optimize/get-overrides-by-agent.mts'
import {
  BUN,
  NPM,
  PNPM,
  VLT,
  YARN_BERRY,
  YARN_CLASSIC,
} from '../../../../../src/constants.mts'

afterEach(() => {
  vi.clearAllMocks()
})

describe('package manager override selection', () => {
  const packageJson = {
    overrides: { leftPad: '1.3.0' },
    pnpm: { overrides: { isOdd: '3.0.1' } },
    resolutions: { chalk: '5.4.1' },
  }
  const envDetails = (agent: string) =>
    ({ agent, editablePkgJson: { content: packageJson } }) as never

  it('maps each package manager to its native override or resolution field', () => {
    expect(getOverridesDataBun(envDetails(BUN))).toEqual({
      type: YARN_BERRY,
      overrides: packageJson.resolutions,
    })
    expect(getOverridesDataNpm(envDetails(NPM))).toEqual({
      type: NPM,
      overrides: packageJson.overrides,
    })
    expect(getOverridesDataPnpm(envDetails(PNPM))).toEqual({
      type: PNPM,
      overrides: packageJson.pnpm.overrides,
    })
    expect(getOverridesDataVlt(envDetails(VLT))).toEqual({
      type: VLT,
      overrides: packageJson.overrides,
    })
    expect(getOverridesDataYarn(envDetails(YARN_BERRY))).toEqual({
      type: YARN_BERRY,
      overrides: packageJson.resolutions,
    })
    expect(getOverridesDataYarnClassic(envDetails(YARN_CLASSIC))).toEqual({
      type: YARN_CLASSIC,
      overrides: packageJson.resolutions,
    })
  })

  it('uses npm overrides for unknown agents and empty objects for absent fields', () => {
    expect(getOverridesData(envDetails('unknown-agent'))).toEqual({
      type: NPM,
      overrides: packageJson.overrides,
    })
    expect(getOverridesDataNpm(envDetails(NPM), {})).toEqual({
      type: NPM,
      overrides: {},
    })
    expect(getOverridesDataPnpm(envDetails(PNPM), {})).toEqual({
      type: PNPM,
      overrides: {},
    })
    expect(getOverridesDataYarn(envDetails(YARN_BERRY), {})).toEqual({
      type: YARN_BERRY,
      overrides: {},
    })
    expect(getOverridesData(envDetails(BUN))).toMatchObject({
      type: YARN_BERRY,
    })
    expect(getOverridesData(envDetails(PNPM))).toMatchObject({ type: PNPM })
    expect(getOverridesData(envDetails(VLT))).toMatchObject({ type: VLT })
    expect(getOverridesData(envDetails(YARN_BERRY))).toMatchObject({
      type: YARN_BERRY,
    })
    expect(getOverridesData(envDetails(YARN_CLASSIC))).toMatchObject({
      type: YARN_CLASSIC,
    })
    expect(getOverridesData(envDetails(NPM))).toMatchObject({ type: NPM })
  })
})

describe('pnpm workspace override files', () => {
  it('reads overrides from the nearest workspace and retains the parsed document', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'workspace-overrides-'),
    )
    const project = path.join(root, 'packages/app')
    const filename = path.join(root, 'pnpm-workspace.yaml')
    const source = 'packages:\n  - packages/*\noverrides:\n  leftPad: 1.3.0\n'
    await fs.mkdir(project, { recursive: true })
    await fs.writeFile(filename, source)
    mockFindUp.mockResolvedValue(filename)

    try {
      const result = await readPnpmWorkspaceOverrides(project)

      expect(result.filename).toBe(filename)
      expect(result.source).toBe(source)
      expect(result.originalOverrides).toEqual({ leftPad: '1.3.0' })
      expect(Object.getPrototypeOf(result.overrides)).toBeNull()
      expect(result.overrides).toEqual({ leftPad: '1.3.0' })
      expect(result.document.toJS()).toMatchObject({
        overrides: { leftPad: '1.3.0' },
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('requires the lockfile and workspace settings to share a root for tracked overrides', async () => {
    const root = path.join(os.tmpdir(), 'workspace-owner')
    const child = path.join(root, 'member')
    mockFindUp.mockResolvedValue(path.join(root, 'pnpm-workspace.yaml'))
    await expect(
      readPnpmWorkspaceOverrides(child, { rootOnly: true }),
    ).rejects.toThrow(`Run socket optimize at the pnpm workspace root: ${root}`)
  })

  it('rejects a workspace file linked to settings outside the project', async () => {
    const parent = await fs.mkdtemp(
      path.join(os.tmpdir(), 'workspace-linked-settings-'),
    )
    try {
      const root = path.join(parent, 'project')
      const filename = path.join(root, 'pnpm-workspace.yaml')
      const target = path.join(parent, 'shared.yaml')
      await fs.mkdir(root)
      await fs.writeFile(target, 'packages: []\n')
      await fs.symlink(target, filename, 'file')
      mockFindUp.mockResolvedValue(filename)
      await expect(
        readPnpmWorkspaceOverrides(root, { rootOnly: true }),
      ).rejects.toThrow('outside the project')
    } finally {
      await fs.rm(parent, { recursive: true, force: true })
    }
  })

  it('defaults a missing workspace file to a root-only package list', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'workspace-overrides-'),
    )
    mockFindUp.mockResolvedValue(undefined)

    try {
      const result = await readPnpmWorkspaceOverrides(root)

      expect(result.filename).toBe(path.join(root, 'pnpm-workspace.yaml'))
      expect(result.source).toBeUndefined()
      expect(result.document.toJS()).toEqual({ packages: [] })
      expect(result.originalOverrides).toEqual({})
      expect(result.overrides).toEqual({})
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('normalizes explicit null YAML while preserving its comments', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'workspace-overrides-null-'),
    )
    const filename = path.join(root, 'pnpm-workspace.yaml')
    await fs.writeFile(filename, '# workspace settings\nnull\n')
    mockFindUp.mockResolvedValue(filename)

    try {
      const result = await readPnpmWorkspaceOverrides(root)

      expect(result.document.toJS()).toEqual({})
      expect(result.document.contents?.commentBefore).toContain(
        'workspace settings',
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('rejects malformed YAML, non-mapping roots, and non-mapping overrides', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'workspace-overrides-invalid-'),
    )
    const filename = path.join(root, 'pnpm-workspace.yaml')
    mockFindUp.mockResolvedValue(filename)

    try {
      await fs.writeFile(filename, 'packages: [unterminated\n')
      await expect(readPnpmWorkspaceOverrides(root)).rejects.toThrow(
        `Cannot read ${filename}:`,
      )

      await fs.writeFile(filename, '- package-a\n')
      await expect(readPnpmWorkspaceOverrides(root)).rejects.toThrow(
        `Expected a YAML mapping in ${filename}`,
      )

      await fs.writeFile(filename, 'overrides: []\n')
      await expect(readPnpmWorkspaceOverrides(root)).rejects.toThrow(
        `Expected an overrides mapping in ${filename}`,
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('propagates workspace read errors other than a missing file', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'workspace-overrides-read-error-'),
    )
    mockFindUp.mockResolvedValue(root)

    try {
      await expect(readPnpmWorkspaceOverrides(root)).rejects.toMatchObject({
        code: 'EISDIR',
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
