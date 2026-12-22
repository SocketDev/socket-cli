import {
  chmodSync,
  promises as fs,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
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
  return { ...actual, renameSync: vi.fn(actual.renameSync) }
})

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
  getSupportedConfigEntries,
  getSupportedConfigKeys,
  isConfigFromFlag,
  isSensitiveConfigKey,
  overrideCachedConfig,
  overrideConfigApiToken,
  resetConfigForTesting,
  updateConfigValue,
} from '../../../../src/utils/config.mts'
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
