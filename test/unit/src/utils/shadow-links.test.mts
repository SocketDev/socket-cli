import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockCmdShim,
  mockGetNpmBinPath,
  mockGetNpxBinPath,
  mockGetPnpmBinPath,
  mockGetYarnBinPath,
  mockIsNpmShadowed,
  mockIsNpxShadowed,
  mockIsPnpmShadowed,
  mockIsYarnShadowed,
  mockShouldSkipShadow,
  mockWin32,
} = vi.hoisted(() => ({
  mockCmdShim: vi.fn(async () => {}),
  mockGetNpmBinPath: vi.fn(() => '/tools/npm'),
  mockGetNpxBinPath: vi.fn(() => '/tools/npx'),
  mockGetPnpmBinPath: vi.fn(() => '/tools/pnpm'),
  mockGetYarnBinPath: vi.fn(() => '/tools/yarn'),
  mockIsNpmShadowed: vi.fn(() => false),
  mockIsNpxShadowed: vi.fn(() => false),
  mockIsPnpmShadowed: vi.fn(() => false),
  mockIsYarnShadowed: vi.fn(() => false),
  mockShouldSkipShadow: vi.fn(() => false),
  mockWin32: { value: false },
}))

vi.mock('cmd-shim', () => ({ default: mockCmdShim }))
vi.mock('../../../../src/utils/dlx-detection.mts', () => ({
  shouldSkipShadow: mockShouldSkipShadow,
}))
vi.mock('../../../../src/utils/npm-paths.mts', () => ({
  getNpmBinPath: mockGetNpmBinPath,
  getNpxBinPath: mockGetNpxBinPath,
  isNpmBinPathShadowed: mockIsNpmShadowed,
  isNpxBinPathShadowed: mockIsNpxShadowed,
}))
vi.mock('../../../../src/utils/pnpm-paths.mts', () => ({
  getPnpmBinPath: mockGetPnpmBinPath,
  isPnpmBinPathShadowed: mockIsPnpmShadowed,
}))
vi.mock('../../../../src/utils/yarn-paths.mts', () => ({
  getYarnBinPath: mockGetYarnBinPath,
  isYarnBinPathShadowed: mockIsYarnShadowed,
}))
vi.mock('../../../../src/constants.mts', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/constants.mts')>()
  return {
    ...actual,
    default: {
      ...actual.default,
      get WIN32() {
        return mockWin32.value
      },
      distPath: '/socket/dist',
    },
  }
})

import {
  installNpmLinks,
  installNpxLinks,
  installPnpmLinks,
  installYarnLinks,
} from '../../../../src/utils/shadow-links.mts'

const installers = [
  {
    name: 'npm',
    install: installNpmLinks,
    bin: '/tools/npm',
    shadowed: mockIsNpmShadowed,
    command: path.join('/socket/dist', 'npm-cli.js'),
    link: path.join('/shadow', 'npm'),
  },
  {
    name: 'npx',
    install: installNpxLinks,
    bin: '/tools/npx',
    shadowed: mockIsNpxShadowed,
    command: path.join('/socket/dist', 'npx-cli.js'),
    link: path.join('/shadow', 'npx'),
  },
  {
    name: 'pnpm',
    install: installPnpmLinks,
    bin: '/tools/pnpm',
    shadowed: mockIsPnpmShadowed,
    command: path.join('/socket/dist', 'pnpm-cli.js'),
    link: path.join('/shadow', 'pnpm'),
  },
  {
    name: 'yarn',
    install: installYarnLinks,
    bin: '/tools/yarn',
    shadowed: mockIsYarnShadowed,
    command: path.join('/socket/dist', 'yarn-cli.js'),
    link: path.join('/shadow', 'yarn'),
  },
] as const

let originalPath: string | undefined

beforeEach(() => {
  originalPath = process.env['PATH']
  process.env['PATH'] = '/usr/bin'
  mockWin32.value = false
  mockShouldSkipShadow.mockReturnValue(false)
  mockCmdShim.mockClear()
  for (const installer of installers) {
    installer.shadowed.mockReturnValue(false)
  }
})

afterEach(() => {
  if (originalPath === undefined) {
    delete process.env['PATH']
  } else {
    process.env['PATH'] = originalPath
  }
})

describe('package-manager shadow link installation', () => {
  it.each(installers)(
    'places the $name shadow directory before PATH when the binary is unshadowed',
    async ({ bin, install }) => {
      await expect(install('/shadow')).resolves.toBe(bin)
      expect(process.env['PATH']?.split(path.delimiter)[0]).toBe('/shadow')
      expect(mockCmdShim).not.toHaveBeenCalled()
    },
  )

  it.each(installers)(
    'leaves PATH alone when the $name binary is already shadowed',
    async ({ bin, install, shadowed }) => {
      shadowed.mockReturnValue(true)

      await expect(install('/shadow')).resolves.toBe(bin)
      expect(process.env['PATH']).toBe('/usr/bin')
      expect(mockCmdShim).not.toHaveBeenCalled()
    },
  )

  it.each(installers)(
    'returns the original $name path without changing PATH in a skipped context',
    async ({ bin, install }) => {
      mockShouldSkipShadow.mockReturnValue(true)

      await expect(install('/shadow')).resolves.toBe(bin)
      expect(process.env['PATH']).toBe('/usr/bin')
      expect(mockCmdShim).not.toHaveBeenCalled()
    },
  )

  it.each(installers)(
    'creates a Windows $name command shim before updating PATH',
    async ({ bin, command, install, link }) => {
      mockWin32.value = true

      await expect(install('/shadow')).resolves.toBe(bin)
      expect(mockCmdShim).toHaveBeenCalledWith(command, link)
      expect(process.env['PATH']?.split(path.delimiter)[0]).toBe('/shadow')
    },
  )
})
