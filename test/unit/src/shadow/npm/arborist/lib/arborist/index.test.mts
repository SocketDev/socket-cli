import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const kInternalsSymbol = Symbol('internals')
  class FakeArborist {
    options: Record<string, unknown>
    diff: unknown[] = []

    constructor(options: Record<string, unknown> = {}) {
      this.options = options
    }

    async reify(...args: unknown[]) {
      return await mocks.fakeReify(this, ...args)
    }
  }
  const fakeNpmRequire = () => FakeArborist
  return {
    FakeArborist,
    getNpmRequire: () => fakeNpmRequire,
    fakeReify: vi.fn(async (arb: FakeArborist, options: unknown) => ({
      actualTree: true,
      options,
      originalOptions: arb.options,
    })),
    findUp: vi.fn(async () => undefined),
    getAlertsMapFromArborist: vi.fn(async () => ({
      alertsMap: new Map(),
      checked: 1,
      skipped: 0,
    })),
    getDetailsFromDiff: vi.fn(() => []),
    getIpc: vi.fn(async () => ({})),
    kInternalsSymbol,
    logAlertsMap: vi.fn(),
    loggerSuccess: vi.fn(),
    loggerLog: vi.fn(),
  }
})

vi.mock('../../../../../../../../src/constants.mts', () => {
  const constants = {
    kInternalsSymbol: mocks.kInternalsSymbol,
    ENV: {
      SOCKET_CLI_ACCEPT_RISKS: false,
      SOCKET_CLI_VIEW_ALL_RISKS: false,
    },
    SOCKET_CLI_SHADOW_ACCEPT_RISKS: 'accept',
    SOCKET_CLI_SHADOW_API_TOKEN: 'apiToken',
    SOCKET_CLI_SHADOW_BIN: 'bin',
    SOCKET_CLI_SHADOW_PROGRESS: 'progress',
    SOCKET_CLI_SHADOW_SILENT: 'silent',
    SOCKET_CLI_ACCEPT_RISKS: 'SOCKET_CLI_ACCEPT_RISKS',
    SOCKET_CLI_VIEW_ALL_RISKS: 'SOCKET_CLI_VIEW_ALL_RISKS',
    spinner: 'spinner',
    [mocks.kInternalsSymbol]: { getIpc: mocks.getIpc },
  }
  return {
    default: constants,
    NODE_MODULES: 'node_modules',
    NPX: 'npx',
  }
})
vi.mock('../../../../../../../../src/utils/npm-paths.mts', () => ({
  getNpmRequire: mocks.getNpmRequire,
}))
vi.mock('../../../../../../../../src/utils/fs.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../../../../src/utils/fs.mts')
  >()),
  findUp: mocks.findUp,
}))
vi.mock('../../../../../../../../src/utils/logger.mts', () => ({
  logger: { success: mocks.loggerSuccess, log: mocks.loggerLog },
}))
vi.mock('../../../../../../../../src/utils/socket-package-alert.mts', () => ({
  logAlertsMap: mocks.logAlertsMap,
}))
vi.mock('../../../../../../../../src/shadow/npm/arborist-helpers.mts', () => ({
  getAlertsMapFromArborist: mocks.getAlertsMapFromArborist,
  getDetailsFromDiff: mocks.getDetailsFromDiff,
}))

import {
  Arborist,
  SafeArborist,
  kCtorArgs,
  kRiskyReify,
} from '../../../../../../../../src/shadow/npm/arborist/lib/arborist/index.mts'

const originalExitCode = process.exitCode

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getIpc.mockResolvedValue({})
  mocks.fakeReify.mockClear()
  mocks.getAlertsMapFromArborist.mockResolvedValue({
    alertsMap: new Map(),
    checked: 1,
    skipped: 0,
  })
  mocks.getDetailsFromDiff.mockReturnValue([])
  mocks.findUp.mockResolvedValue(undefined)
  process.exitCode = undefined
})

afterEach(() => {
  process.exitCode = originalExitCode
})

describe('SafeArborist construction and safe reification', () => {
  it('forces safe constructor defaults while preserving the original arguments', () => {
    const options = { path: '/repo', save: true, audit: true }
    const arb = new SafeArborist(options, 'extra' as never)

    expect(arb.options).toMatchObject({
      path: '/repo',
      save: false,
      audit: false,
      dryRun: true,
      fund: false,
      ignoreScripts: true,
      progress: false,
      silent: true,
    })
    expect(arb[kCtorArgs]).toEqual([options, 'extra'])
  })

  it('defaults its root to the current working directory', () => {
    const arb = new SafeArborist()
    expect(arb.options.path).toBe(process.cwd())
  })

  it('uses a fresh Arborist with original options when no shadow IPC is present', async () => {
    const arb = new SafeArborist({ path: '/repo', save: true })
    const options = { packageLock: false }

    await expect(arb.reify(options)).resolves.toMatchObject({
      actualTree: true,
    })

    expect(mocks.getAlertsMapFromArborist).not.toHaveBeenCalled()
    expect(mocks.fakeReify).toHaveBeenCalledWith(expect.any(Arborist), {
      packageLock: false,
      progress: false,
    })
    expect(arb.options).toMatchObject({ path: '/repo', save: true })
  })

  it('uses safe npm options and runs risk checks for the shadow npm process', async () => {
    mocks.getIpc.mockResolvedValue({
      bin: 'npm',
      apiToken: 'token',
      progress: true,
    })
    mocks.findUp.mockResolvedValue('/repo/node_modules')
    mocks.getDetailsFromDiff.mockReturnValue([{ name: 'pkg' }])
    const arb = new SafeArborist({ path: '/repo' })
    arb.diff = [{ action: 'change' }]

    await expect(arb.reify({ save: true })).resolves.toMatchObject({
      actualTree: true,
    })

    expect(mocks.fakeReify).toHaveBeenNthCalledWith(
      1,
      arb,
      expect.objectContaining({
        audit: false,
        dryRun: true,
        fund: false,
        ignoreScripts: true,
        progress: false,
        save: false,
      }),
    )
    expect(mocks.getAlertsMapFromArborist).toHaveBeenCalledWith(
      arb,
      [{ name: 'pkg' }],
      {
        apiToken: 'token',
        spinner: 'spinner',
        filter: {
          actions: ['error', 'monitor', 'warn'],
          existing: false,
        },
      },
    )
    expect(mocks.loggerSuccess).toHaveBeenCalledWith(
      'Socket npm found no new risks',
    )
  })

  it('prints the requested package when the shadow process is npx', async () => {
    mocks.getIpc.mockResolvedValue({ bin: 'npx' })
    const arb = new SafeArborist()

    await arb.reify({ add: ['example-package'] })

    expect(mocks.loggerLog).toHaveBeenCalledWith('Running example-package')
    expect(mocks.getAlertsMapFromArborist).toHaveBeenCalledWith(
      arb,
      [],
      expect.objectContaining({
        filter: {
          actions: ['error', 'monitor', 'warn'],
          existing: true,
        },
      }),
    )
  })

  it.each([
    ['npm', 0],
    ['npm', 2],
    ['npx', 0],
    ['npx', 2],
  ] as const)(
    'reports skipped packages for %s with %i checked',
    async (bin, checked) => {
      mocks.getIpc.mockResolvedValue({ bin })
      mocks.getAlertsMapFromArborist.mockResolvedValue({
        alertsMap: new Map(),
        checked,
        skipped: 1,
      })
      const arb = new SafeArborist()
      await arb.reify({ add: ['https://example.test/file?token=private'] })
      expect(mocks.loggerSuccess).not.toHaveBeenCalled()
      expect(mocks.loggerLog).toHaveBeenCalledWith(
        `Socket ${bin} checked ${checked} and skipped 1.`,
      )
      expect(mocks.loggerLog).not.toHaveBeenCalledWith(
        expect.stringContaining('private'),
      )
      if (bin === 'npx') {
        expect(mocks.loggerLog).toHaveBeenCalledWith('Running npx')
      }
    },
  )

  it('limits a dry-run report to blocking alerts and throws when any are found', async () => {
    mocks.getIpc.mockResolvedValue({ bin: 'npm', progress: true })
    mocks.getAlertsMapFromArborist.mockResolvedValue({
      alertsMap: new Map([['pkg', []]]),
      checked: 1,
      skipped: 0,
    })
    const arb = new SafeArborist()

    await expect(arb.reify({ dryRun: true })).rejects.toThrow(
      'Socket npm exiting due to risks',
    )

    expect(process.exitCode).toBe(1)
    expect(mocks.getAlertsMapFromArborist).toHaveBeenCalledWith(
      arb,
      [],
      expect.objectContaining({
        filter: { actions: ['error'], blocked: true, existing: true },
      }),
    )
    expect(mocks.logAlertsMap).toHaveBeenCalledOnce()
    expect(mocks.fakeReify).toHaveBeenCalledOnce()
  })
})
