import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as nodeModule from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { resolveBlessedTerm } from '../../src/constants.mts'
import { envAsString } from '../../src/utils/env.mts'

describe('Blessed terminal selection', () => {
  it('honors an explicitly configured TERM on every platform', () => {
    expect(resolveBlessedTerm('xterm-256color', true)).toBe('xterm-256color')
    expect(resolveBlessedTerm('xterm', false)).toBe('xterm')
  })

  it('uses platform fallbacks when TERM is not set', () => {
    expect(resolveBlessedTerm(undefined, true)).toBe('windows-ansi')
    expect(resolveBlessedTerm(undefined, false)).toBe('xterm')
  })
})

describe('Sentry initialization', () => {
  it('keeps the first registered client', async ({ onTestFinished }) => {
    // Registration lasts for the lifetime of the constants module.
    vi.resetModules()
    onTestFinished(() => {
      vi.resetModules()
    })
    const { default: constants } = await import('../../src/constants.mts')
    const internals = constants[constants.kInternalsSymbol]
    const client = { captureException: vi.fn() }
    expect(internals.getSentry()).toBeUndefined()
    expect(internals.setSentry(client)).toBe(true)
    expect(internals.setSentry({ ...client })).toBe(false)
    expect(internals.getSentry()).toBe(client)
  })
})

describe('application data directory discovery', () => {
  it.skipIf(typeof nodeModule.registerHooks !== 'function')(
    'reports a missing Windows application data directory',
    async () => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'socket-appdata-'))
      const fixture = path.join(root, 'logger.cjs')
      const warning = path.join(root, 'warning')
      writeFileSync(
        fixture,
        `exports.logger = { warn: text => require('node:fs').writeFileSync(${JSON.stringify(warning)}, text) }`,
      )
      const hook = nodeModule.registerHooks({
        resolve(specifier, context, nextResolve) {
          return nextResolve(
            specifier === './utils.js' ? fixture : specifier,
            context,
          )
        },
      })
      vi.stubEnv('LOCALAPPDATA', undefined)
      vi.stubGlobal(
        'process',
        Object.create(process, {
          platform: { value: 'win32' },
        }),
      )
      vi.resetModules()
      try {
        const { default: constants } = await import('../../src/constants.mts')
        expect(constants.socketAppDataPath).toBeUndefined()
        expect(readFileSync(warning, 'utf8')).toBe('Missing %LOCALAPPDATA%.')
      } finally {
        hook.deregister()
        vi.unstubAllGlobals()
        vi.unstubAllEnvs()
        vi.resetModules()
        rmSync(root, { recursive: true, force: true })
      }
    },
  )

  const platforms = ['darwin', 'linux'] as const
  it.each(platforms)(
    'handles missing app data settings on %s',
    async platform => {
      const subprocess = Object.create(process, {
        platform: { value: platform },
        env: {
          value: {
            ...process.env,
            HOME: undefined,
            LOCALAPPDATA: undefined,
            XDG_DATA_HOME: undefined,
          },
        },
      })
      vi.stubGlobal('process', subprocess)
      vi.resetModules()
      try {
        const { default: constants } = await import('../../src/constants.mts')
        expect(constants.socketAppDataPath).toBe(
          path.join(
            constants.homePath,
            platform === 'darwin'
              ? 'Library/Application Support'
              : '.local/share',
            'socket/settings',
          ),
        )
      } finally {
        vi.unstubAllGlobals()
        vi.resetModules()
      }
    },
  )
})

it('converts non-string configuration values to their trimmed text', () => {
  expect(envAsString(42)).toBe('42')
  expect(envAsString(false)).toBe('false')
})
