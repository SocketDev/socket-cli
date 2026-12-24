import {
  chmodSync,
  closeSync,
  fchmodSync,
  promises as fs,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockConfigDirectory = vi.hoisted(() => ({
  value: undefined as string | undefined,
}))

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    closeSync: vi.fn(actual.closeSync),
    fchmodSync: vi.fn(actual.fchmodSync),
    fstatSync: vi.fn(actual.fstatSync),
    lstatSync: vi.fn(actual.lstatSync),
    openSync: vi.fn(actual.openSync),
    readFileSync: vi.fn(actual.readFileSync),
    renameSync: vi.fn(actual.renameSync),
  }
})

vi.mock('../../../../src/utils/debug.mts', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../src/utils/debug.mts')>()),
  debugFn: vi.fn(),
}))

vi.mock('../../../../src/constants.mts', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../../src/constants.mts')>()
  return {
    ...actual,
    default: new Proxy(actual.default, {
      get(target, key, receiver) {
        if (key === 'socketAppDataPath') {
          return mockConfigDirectory.value
        }
        return Reflect.get(target, key, receiver)
      },
    }),
  }
})

import { handleConfigSet } from '../../../../src/commands/config/handle-config-set.mts'
import { applyLogin } from '../../../../src/commands/login/apply-login.mts'
import constants from '../../../../src/constants.mts'
import {
  findSocketYmlSync,
  getConfigValue,
  getConfigValueOrUndef,
  getSavedTokenSource,
  getSupportedConfigEntries,
  getSupportedConfigKeys,
  isConfigFromFlag,
  isSensitiveConfigKey,
  overrideCachedConfig,
  overrideConfigApiToken,
  replaceSavedTokenSource,
  resetConfigForTesting,
  restrictSavedConfig,
  updateConfigValue,
} from '../../../../src/utils/config.mts'
import { debugFn } from '../../../../src/utils/debug.mts'
import { logger } from '../../../../src/utils/logger.mts'
import { testPath } from '../../../utils.mts'

const fixtureBaseDir = path.join(testPath, 'fixtures/utils/config')
const temporaryDirectories: string[] = []

function readFileMode(filePath: string): number {
  return statSync(filePath).mode & 0o777
}

function useIsolatedAppDataDirectory(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-config-home-'))
  temporaryDirectories.push(directory)
  mockConfigDirectory.value = directory
  return directory
}

function savedConfig() {
  const settings = useIsolatedAppDataDirectory()
  const file = path.join(settings, 'config.json')
  writeFileSync(
    file,
    Buffer.from('{"defaultOrg":"example"}').toString('base64'),
  )
  chmodSync(settings, 0o755)
  chmodSync(file, 0o644)
  return { settings, file }
}

async function flushConfigWrites(): Promise<void> {
  await new Promise<void>(resolve => process.nextTick(resolve))
}

describe('utils/config', () => {
  afterEach(() => {
    resetConfigForTesting()
    mockConfigDirectory.value = undefined
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { force: true, recursive: true })
    }
  })

  describe('updateConfigValue', () => {
    beforeEach(() => {
      overrideCachedConfig({})
    })

    it('should return object for applying a change', () => {
      expect(
        updateConfigValue('defaultOrg', 'fake_test_org'),
      ).toMatchInlineSnapshot(`
        {
          "data": "The active config is read-only because it was fully overridden by the --config flag, SOCKET_CLI_CONFIG, or SOCKET_CLI_NO_API_TOKEN. Remove the override to save changes to disk.",
          "message": "Config key 'defaultOrg' was updated",
          "ok": true,
        }
      `)
    })

    it('marks the API token as sensitive when listing supported options', () => {
      expect(
        getSupportedConfigEntries()
          .filter(([key]) => isSensitiveConfigKey(key))
          .map(([key]) => key),
      ).toEqual(['apiToken'])
      // @ts-expect-error An unrecognized key may arrive from the command line.
      expect(getConfigValueOrUndef('unknown-option')).toBeUndefined()
    })

    it('treats the legacy apiKey as sensitive without accepting it as a new setting', () => {
      expect(isSensitiveConfigKey('apiKey')).toBe(true)
      expect(getSupportedConfigKeys()).not.toContain('apiKey')
    })

    it('should warn for invalid key', () => {
      expect(
        updateConfigValue(
          // @ts-expect-error
          'nawthiswontwork',
          'fake_test_org',
        ),
      ).toMatchInlineSnapshot(`
        {
          "data": undefined,
          "message": "Invalid config key: nawthiswontwork",
          "ok": false,
        }
      `)
    })

    it('normalizes the organization alias when reading and rejects unknown keys', () => {
      updateConfigValue('defaultOrg', 'example-org')
      expect(getConfigValue('org')).toEqual({ ok: true, data: 'example-org' })
      // @ts-expect-error Unknown keys can arrive from CLI arguments.
      expect(getConfigValue('unknown')).toMatchObject({ ok: false })
    })
    it('treats string boolean preferences differently from literal organization names', () => {
      updateConfigValue('skipAskToPersistDefaultOrg', 'true')
      expect(getConfigValue('skipAskToPersistDefaultOrg').data).toBe(true)
      updateConfigValue('skipAskToPersistDefaultOrg', 'unset')
      expect(
        getConfigValueOrUndef('skipAskToPersistDefaultOrg'),
      ).toBeUndefined()
      const warn = vi.spyOn(logger, 'warn').mockReturnValue(logger)
      updateConfigValue('defaultOrg', 'false')
      expect(getConfigValueOrUndef('defaultOrg')).toBe('false')
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('as a string'))
    })
    it('reports a corrupt saved config and falls back to defaults', () => {
      const directory = useIsolatedAppDataDirectory()
      resetConfigForTesting()
      writeFileSync(path.join(directory, 'config.json'), 'invalid base64')
      const warn = vi.spyOn(logger, 'warn').mockReturnValue(logger)
      expect(getConfigValueOrUndef('defaultOrg')).toBeUndefined()
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Failed to parse config'),
      )
    })

    it('stores the active OAuth mode without exposing it as a user config key', () => {
      expect(updateConfigValue('authType', 'oauth').ok).toBe(true)
      expect(getConfigValueOrUndef('authType')).toBe('oauth')
      expect(getSupportedConfigKeys()).not.toContain('authType')
    })

    it('persists a new setting as base64 JSON under the isolated app data directory', async () => {
      const configDirectory = useIsolatedAppDataDirectory()
      resetConfigForTesting()

      expect(updateConfigValue('defaultOrg', 'socket-team')).toMatchObject({
        ok: true,
        message: "Config key 'defaultOrg' was updated",
      })
      await flushConfigWrites()

      const stored = readFileSync(
        path.join(configDirectory, 'config.json'),
        'utf8',
      )
      expect(
        JSON.parse(Buffer.from(stored, 'base64').toString('utf8')),
      ).toEqual({ defaultOrg: 'socket-team' })
    })

    it('switches an OAuth session to a saved API token on Windows', async () => {
      const directory = useIsolatedAppDataDirectory()
      resetConfigForTesting()
      const original = Object.getOwnPropertyDescriptor(process, 'platform')!
      Object.defineProperty(process, 'platform', {
        ...original,
        value: 'win32',
      })
      try {
        updateConfigValue('authType', 'oauth')
        await handleConfigSet({
          key: 'apiToken',
          outputKind: 'json',
          value: 'fixture-token',
        })
        await flushConfigWrites()
        const stored = readFileSync(path.join(directory, 'config.json'), 'utf8')
        expect(
          JSON.parse(Buffer.from(stored, 'base64').toString('utf8')),
        ).toMatchObject({
          authType: 'api-token',
          apiToken: 'fixture-token',
        })
      } finally {
        Object.defineProperty(process, 'platform', original)
      }
    })

    it('clears the vault reference when config set saves a replacement API token', async () => {
      const directory = useIsolatedAppDataDirectory()
      const configFile = path.join(directory, 'config.json')
      writeFileSync(
        configFile,
        Buffer.from(
          JSON.stringify({
            authType: 'external-token',
            tokenSource: {
              provider: '1password',
              reference: 'op://vault/item/password',
              apiOrigin: 'https://api.socket.dev',
            },
            defaultOrg: 'socket-team',
          }),
        ).toString('base64'),
      )
      resetConfigForTesting()

      await handleConfigSet({
        key: 'apiToken',
        outputKind: 'json',
        value: 'fixture-token',
      })

      expect(
        JSON.parse(
          Buffer.from(readFileSync(configFile, 'utf8'), 'base64').toString(),
        ),
      ).toEqual({
        authType: 'api-token',
        apiToken: 'fixture-token',
        defaultOrg: 'socket-team',
      })
    })

    it('keeps the stored source in memory and on disk when replacement fails', () => {
      const directory = useIsolatedAppDataDirectory()
      const configFile = path.join(directory, 'config.json')
      const source = {
        provider: 'keychain',
        reference: 'keychain-account',
        apiOrigin: 'https://api.socket.dev',
      }
      const original = Buffer.from(
        JSON.stringify({ authType: 'external-token', tokenSource: source }),
      ).toString('base64')
      writeFileSync(configFile, original)
      resetConfigForTesting()
      expect(getSavedTokenSource()).toEqual(source)
      vi.mocked(renameSync).mockImplementationOnce(() => {
        throw new Error('cannot replace config')
      })

      expect(() =>
        replaceSavedTokenSource('oauth', { apiToken: null }),
      ).toThrow('cannot replace config')

      expect(getSavedTokenSource()).toEqual(source)
      expect(readFileSync(configFile, 'utf8')).toBe(original)
    })

    it('keeps the current token and file formatting when removing a legacy key', async () => {
      const dir = useIsolatedAppDataDirectory()
      const configFile = path.join(dir, 'config.json')
      const existing =
        '{\r\n\t"apiKey": "old-token",\r\n\t"apiToken": "current-token"\r\n}\r\n'
      writeFileSync(configFile, Buffer.from(existing).toString('base64'))
      resetConfigForTesting()

      expect(getConfigValueOrUndef('apiToken')).toBe('current-token')
      await flushConfigWrites()
      const saved = Buffer.from(readFileSync(configFile, 'utf8'), 'base64')
      expect(saved.toString()).toBe(
        '{\r\n\t"apiToken": "current-token"\r\n}\r\n',
      )
    })

    it('migrates a saved apiKey to apiToken and writes the migrated config', async () => {
      const configDirectory = useIsolatedAppDataDirectory()
      const configFile = path.join(configDirectory, 'config.json')
      const legacy = Buffer.from(
        JSON.stringify({ apiKey: 'legacy-token', defaultOrg: 'socket-team' }),
      ).toString('base64')
      mkdirSync(configDirectory, { recursive: true })
      writeFileSync(configFile, legacy)
      resetConfigForTesting()

      expect(getConfigValueOrUndef('apiToken')).toBe('legacy-token')
      await flushConfigWrites()

      const stored = readFileSync(configFile, 'utf8')
      expect(
        JSON.parse(Buffer.from(stored, 'base64').toString('utf8')),
      ).toEqual({ defaultOrg: 'socket-team', apiToken: 'legacy-token' })
    })
  })

  it('persists API-token login and clears stale endpoint overrides', async () => {
    useIsolatedAppDataDirectory()
    resetConfigForTesting()
    applyLogin(
      'first-test-token',
      ['first-test-org'],
      'https://api.example.test',
      'https://proxy.example.test',
    )
    await flushConfigWrites()
    resetConfigForTesting()

    expect(getConfigValueOrUndef('apiToken')).toBe('first-test-token')
    expect(getConfigValueOrUndef('authType')).toBe('api-token')
    expect(getConfigValueOrUndef('enforcedOrgs')).toEqual(['first-test-org'])
    expect(getConfigValueOrUndef('apiBaseUrl')).toBe('https://api.example.test')
    expect(getConfigValueOrUndef('apiProxy')).toBe('https://proxy.example.test')

    applyLogin('replacement-test-token', [], undefined, undefined)
    await flushConfigWrites()
    resetConfigForTesting()

    expect(getConfigValueOrUndef('apiToken')).toBe('replacement-test-token')
    expect(getConfigValueOrUndef('enforcedOrgs')).toEqual([])
    expect(getConfigValueOrUndef('apiBaseUrl')).toBeUndefined()
    expect(getConfigValueOrUndef('apiProxy')).toBeUndefined()
  })

  describe.skipIf(process.platform === 'win32')('file permissions', () => {
    beforeEach(() => {
      resetConfigForTesting()
      vi.clearAllMocks()
    })

    describe.skipIf(!process.geteuid?.())('restrictSavedConfig', () => {
      it('restricts a saved config and leaves private paths alone on repeat calls', () => {
        const { file, settings } = savedConfig()
        restrictSavedConfig(settings, file)
        expect(readFileMode(settings)).toBe(0o700)
        expect(readFileMode(file)).toBe(0o600)
        expect(fchmodSync).toHaveBeenCalledTimes(2)

        vi.mocked(openSync).mockClear()
        restrictSavedConfig(settings, file)
        expect(openSync).not.toHaveBeenCalled()
      })

      it.each(['dev', 'ino', 'uid'] as const)(
        'closes the descriptor without changing permissions when %s differs',
        field => {
          const { file, settings } = savedConfig()
          const info = statSync(settings)
          vi.mocked(fstatSync).mockReturnValueOnce({
            ...info,
            [field]: info[field] + 1,
          })

          restrictSavedConfig(settings, file)

          const descriptor = vi.mocked(openSync).mock.results[0]?.value
          expect(descriptor).toEqual(expect.any(Number))
          expect(closeSync).toHaveBeenCalledExactlyOnceWith(descriptor)
          expect(fchmodSync).not.toHaveBeenCalled()
          expect(readFileMode(settings)).toBe(0o755)
          expect(readFileMode(file)).toBe(0o644)
        },
      )

      it('closes the descriptor when changing permissions fails', () => {
        const { file, settings } = savedConfig()
        vi.mocked(fchmodSync).mockImplementationOnce(() => {
          throw new Error('permission change failed')
        })

        restrictSavedConfig(settings, file)

        const descriptor = vi.mocked(openSync).mock.results[0]?.value
        expect(descriptor).toEqual(expect.any(Number))
        expect(closeSync).toHaveBeenCalledExactlyOnceWith(descriptor)
        expect(debugFn).toHaveBeenCalledExactlyOnceWith(
          'notice',
          settings,
          'UNKNOWN',
        )
        expect(readFileMode(file)).toBe(0o644)
      })

      it('preserves read-only owner permissions', () => {
        const { file, settings } = savedConfig()
        chmodSync(file, 0o444)
        restrictSavedConfig(settings, file)
        expect(readFileMode(file)).toBe(0o400)
      })

      it('still restricts the settings folder when the config file is missing', () => {
        const settings = useIsolatedAppDataDirectory()
        chmodSync(settings, 0o755)
        restrictSavedConfig(settings, path.join(settings, 'config.json'))
        expect(readFileMode(settings)).toBe(0o700)
        expect(debugFn).not.toHaveBeenCalled()
      })
    })

    describe.skipIf(!process.geteuid?.())('loading older settings', () => {
      it('restricts access on the first read and leaves private paths alone', () => {
        const { file, settings } = savedConfig()
        expect(getConfigValueOrUndef('defaultOrg')).toBe('example')
        expect(readFileMode(settings)).toBe(0o700)
        expect(readFileMode(file)).toBe(0o600)
        expect(fchmodSync).toHaveBeenCalledTimes(2)

        vi.mocked(fchmodSync).mockClear()
        resetConfigForTesting()
        expect(getConfigValueOrUndef('defaultOrg')).toBe('example')
        expect(fchmodSync).not.toHaveBeenCalled()
      })

      it.each(['lstat', 'chmod'])(
        'still loads config if %s fails',
        operation => {
          const { file, settings } = savedConfig()
          chmodSync(settings, 0o700)
          const fail = () => {
            throw Object.assign(new Error(`${operation}: sensitive details`), {
              code: 'EPERM',
            })
          }
          if (operation === 'lstat') {
            vi.mocked(lstatSync).mockImplementationOnce(fail)
          } else {
            vi.mocked(fchmodSync).mockImplementationOnce(fail)
          }
          expect(getConfigValueOrUndef('defaultOrg')).toBe('example')
          expect(debugFn).toHaveBeenCalledExactlyOnceWith(
            'notice',
            operation === 'lstat' ? settings : file,
            'EPERM',
          )
        },
      )
    })

    it.each(['file', 'folder'])('leaves a linked %s alone', kind => {
      const { file, settings } = savedConfig()
      const dir = useIsolatedAppDataDirectory()
      if (kind === 'folder') {
        const link = path.join(dir, 'settings')
        symlinkSync(settings, link)
        mockConfigDirectory.value = link
      } else {
        symlinkSync(file, path.join(dir, 'config.json'))
      }
      expect(getConfigValueOrUndef('defaultOrg')).toBe('example')
      expect(fchmodSync).not.toHaveBeenCalled()
      expect(readFileMode(file)).toBe(0o644)
    })

    it.each([0, (process.geteuid?.() ?? 0) + 1])(
      'skips permission changes for uid %i',
      uid => {
        savedConfig()
        vi.spyOn(process, 'geteuid').mockReturnValue(uid)
        expect(getConfigValueOrUndef('defaultOrg')).toBe('example')
        expect(fchmodSync).not.toHaveBeenCalled()
      },
    )

    it('skips file access for a padded SOCKET_CLI_CONFIG override', () => {
      savedConfig()
      vi.stubEnv('SOCKET_CLI_CONFIG', '  {"defaultOrg":"override"}\n')
      expect(getConfigValueOrUndef('defaultOrg')).toBe('override')
      expect(lstatSync).not.toHaveBeenCalled()
      expect(readFileSync).not.toHaveBeenCalled()
      expect(fchmodSync).not.toHaveBeenCalled()
    })

    it('keeps saved settings writable when the override is blank', async () => {
      const { file } = savedConfig()
      vi.stubEnv('SOCKET_CLI_CONFIG', ' \t\r\n ')
      expect(getConfigValueOrUndef('defaultOrg')).toBe('example')
      expect(isConfigFromFlag()).toBe(false)
      expect(updateConfigValue('defaultOrg', 'updated').ok).toBe(true)
      await flushConfigWrites()
      expect(
        JSON.parse(
          Buffer.from(readFileSync(file, 'utf8'), 'base64').toString(),
        ),
      ).toEqual({ defaultOrg: 'updated' })
    })

    it('keeps saved settings out of an invalid nonblank override', () => {
      savedConfig()
      vi.stubEnv('SOCKET_CLI_CONFIG', ' { ')
      expect(getConfigValueOrUndef('defaultOrg')).toBeUndefined()
      expect(isConfigFromFlag()).toBe(true)
      expect(readFileSync).not.toHaveBeenCalled()
      expect(fchmodSync).not.toHaveBeenCalled()
    })

    it('keeps the saved config when replacement fails and uses a new path on retry', async () => {
      const configDirectory = useIsolatedAppDataDirectory()
      const configFile = path.join(configDirectory, 'config.json')
      const original = Buffer.from(
        JSON.stringify({ apiToken: 'saved-token', defaultOrg: 'old-org' }),
      ).toString('base64')
      writeFileSync(configFile, original)
      resetConfigForTesting()
      expect(getConfigValueOrUndef('defaultOrg')).toBe('old-org')

      const replacementError = new Error('Config replacement failed')
      const rename = vi.mocked(renameSync)
      rename.mockClear()
      rename.mockImplementationOnce(() => {
        throw replacementError
      })
      let save: (() => void) | undefined
      // Run the scheduled write directly so the test can catch its error.
      const nextTick = vi
        .spyOn(process, 'nextTick')
        .mockImplementationOnce(callback => {
          save = () => callback()
        })
      try {
        updateConfigValue('defaultOrg', 'new-org')
      } finally {
        nextTick.mockRestore()
      }

      expect(save).toThrow(replacementError)
      expect(readFileSync(configFile, 'utf8')).toBe(original)
      expect(readdirSync(configDirectory)).toEqual(['config.json'])
      expect(rename).toHaveBeenCalledOnce()

      updateConfigValue('defaultOrg', 'new-org')
      await flushConfigWrites()

      expect(rename).toHaveBeenCalledTimes(2)
      expect(rename.mock.calls[0]![0]).not.toBe(rename.mock.calls[1]![0])
      expect(readdirSync(configDirectory)).toEqual(['config.json'])
      expect(
        JSON.parse(
          Buffer.from(readFileSync(configFile, 'utf8'), 'base64').toString(),
        ),
      ).toEqual({ apiToken: 'saved-token', defaultOrg: 'new-org' })
    })

    it('creates the settings directory and config file owner-only', async () => {
      const settingsDirectory = path.join(
        useIsolatedAppDataDirectory(),
        'socket',
        'settings',
      )
      mockConfigDirectory.value = settingsDirectory
      resetConfigForTesting()

      updateConfigValue('defaultOrg', 'socket-team')
      await flushConfigWrites()

      expect(readFileMode(settingsDirectory)).toBe(0o700)
      expect(readFileMode(path.join(settingsDirectory, 'config.json'))).toBe(
        0o600,
      )
    })

    it('tightens an existing world-readable config file on save', async () => {
      const configDirectory = useIsolatedAppDataDirectory()
      const configFile = path.join(configDirectory, 'config.json')
      writeFileSync(
        configFile,
        Buffer.from(JSON.stringify({ defaultOrg: 'socket-team' })).toString(
          'base64',
        ),
      )
      chmodSync(configFile, 0o644)
      resetConfigForTesting()

      updateConfigValue('defaultOrg', 'socket-docs')
      await flushConfigWrites()

      expect(readFileMode(configFile)).toBe(0o600)
      expect(readdirSync(configDirectory)).toEqual(['config.json'])
      const stored = readFileSync(configFile, 'utf8')
      expect(
        JSON.parse(Buffer.from(stored, 'base64').toString('utf8')),
      ).toEqual({ defaultOrg: 'socket-docs' })
    })
  })

  describe('read-only state', () => {
    it('does not mark the config read-only when only the API token is overridden via env', () => {
      // A token from SOCKET_CLI_API_TOKEN / SOCKET_SECURITY_API_TOKEN overrides
      // auth only; unrelated keys must still be persistable.
      resetConfigForTesting()
      overrideConfigApiToken('sktsec_faketoken')
      expect(isConfigFromFlag()).toBe(false)
    })

    it('marks the config read-only when fully overridden via --config / SOCKET_CLI_CONFIG', () => {
      resetConfigForTesting()
      overrideCachedConfig({})
      expect(isConfigFromFlag()).toBe(true)
    })

    it('marks the config read-only when no token is forced (SOCKET_CLI_NO_API_TOKEN)', () => {
      resetConfigForTesting()
      overrideConfigApiToken(undefined)
      expect(isConfigFromFlag()).toBe(true)
    })

    it('clears cached settings when API tokens are disabled', () => {
      overrideCachedConfig('{"apiToken":"test-token","defaultOrg":"example"}')
      expect(getConfigValueOrUndef('defaultOrg')).toBe('example')
      overrideConfigApiToken(undefined)
      expect(getConfigValueOrUndef('apiToken')).toBeUndefined()
      expect(getConfigValueOrUndef('defaultOrg')).toBeUndefined()
    })

    it('locks configuration to empty values after an invalid override', () => {
      resetConfigForTesting()

      expect(overrideCachedConfig('{ invalid json')).toMatchObject({
        ok: false,
        message: 'Could not parse Config as JSON',
      })
      expect(isConfigFromFlag()).toBe(true)
      expect(getConfigValueOrUndef('defaultOrg')).toBeUndefined()
    })

    it('rejects valid JSON values that are not configuration objects', () => {
      resetConfigForTesting()

      expect(overrideCachedConfig('null')).toMatchObject({
        ok: false,
        message: 'Could not parse Config as JSON',
      })
      expect(isConfigFromFlag()).toBe(false)
    })

    it('accepts the legacy apiKey in an override without writing it to disk', () => {
      const directory = useIsolatedAppDataDirectory()
      expect(overrideCachedConfig('{"apiKey":"legacy-token"}').ok).toBe(true)
      expect(getConfigValueOrUndef('apiToken')).toBe('legacy-token')
      expect(readdirSync(directory)).toEqual([])
    })

    it('prefers apiToken over a legacy apiKey in a configuration override', () => {
      resetConfigForTesting()
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger)

      expect(
        overrideCachedConfig(
          JSON.stringify({ apiKey: 'legacy-token', apiToken: 'current-token' }),
        ),
      ).toMatchObject({ ok: true })
      expect(getConfigValueOrUndef('apiToken')).toBe('current-token')
      expect(getConfigValueOrUndef('apiKey')).toBe('current-token')
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('had both apiToken and apiKey'),
      )
    })
  })

  describe('findSocketYmlSync', () => {
    it('should find socket.yml when walking up directory tree', () => {
      // This test verifies that findSocketYmlSync correctly walks up the directory
      // tree and finds socket.yml at the repository root.
      const result = findSocketYmlSync(path.join(fixtureBaseDir, 'nonexistent'))

      // The result should be ok and find the root socket.yml.
      expect(result.ok).toBe(true)
      expect(result.data).toBeDefined()
      expect(result.data?.parsed).toBeDefined()
      expect(result.data?.path).toContain('socket.yml')
    })

    it('should handle when no socket.yml exists (regression test for .parsed access)', async () => {
      // This test ensures we don't regress on the error:
      // "Cannot read properties of undefined (reading 'parsed')"
      // when socketYmlResult.data is undefined.
      //
      // Create an isolated temporary directory outside the repository.
      // This ensures no parent directories contain socket.yml.
      const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'socket-test-'))
      const isolatedDir = path.join(tmpDir, 'deep', 'nested', 'directory')
      await fs.mkdir(isolatedDir, { recursive: true })

      try {
        const result = findSocketYmlSync(isolatedDir)

        // The result should be ok but with undefined data.
        expect(result.ok).toBe(true)
        expect(result.data).toBe(undefined)
      } finally {
        // Clean up the temporary directory.
        rmSync(tmpDir, { force: true, recursive: true })
      }
    })

    it('returns a parse error when the nearest socket.yml is malformed', async () => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'socket-config-yml-'))
      temporaryDirectories.push(root)
      const nested = path.join(root, 'nested')
      await fs.mkdir(nested, { recursive: true })
      await fs.writeFile(path.join(root, 'socket.yml'), 'org: [broken')

      expect(findSocketYmlSync(nested)).toMatchObject({
        ok: false,
        message: expect.stringContaining('unable to parse'),
        cause: expect.any(String),
      })
    })
  })
})
