/**
 * Configuration utilities for Socket CLI.
 * Manages CLI configuration including API tokens, org settings, and preferences.
 *
 * Configuration Hierarchy (highest priority first):
 * 1. Environment variables (SOCKET_CLI_*)
 * 2. Command-line --config flag
 * 3. Persisted config file (base64 encoded JSON)
 *
 * Supported Config Keys:
 * - apiBaseUrl: Socket API endpoint URL
 * - apiProxy: Proxy for API requests
 * - apiToken: Authentication token for Socket API
 * - defaultOrg/org: Default organization slug
 * - enforcedOrgs: Organizations with enforced security policies
 *
 * Key Functions:
 * - findSocketYmlSync: Locate socket.yml configuration file
 * - getConfigValue: Retrieve configuration value by key
 * - loadSocketConfig: Parsed socket.yml, if one is found and valid
 * - overrideCachedConfig: Apply temporary config overrides
 * - updateConfigValue: Persist configuration changes
 */

import {
  closeSync,
  fchmodSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

import { debugConfig, debugDir, debugFn } from './debug.mts'
import { EditableJson } from './editable-json.mts'
import { errorMessage, isErrnoException } from './errors.mts'
import { safeReadFileSync } from './fs.mts'
import { logger } from './logger.mts'
import { parseSocketConfig } from './socket-yml/parse.mts'
import { naturalCompare } from './sorts.mts'
import constants, {
  CONFIG_KEY_API_BASE_URL,
  CONFIG_KEY_API_PROXY,
  CONFIG_KEY_API_TOKEN,
  CONFIG_KEY_AUTH_TYPE,
  CONFIG_KEY_DEFAULT_ORG,
  CONFIG_KEY_ENFORCED_ORGS,
  CONFIG_KEY_ORG,
  SOCKET_YAML,
  SOCKET_YML,
} from '../constants.mts'

import type { CResult } from '../types.mts'
import type { SocketYml } from './socket-yml/parse.mts'
import type { TokenSource } from './token-store.mts'

export interface LocalConfig {
  authType?: 'api-token' | 'external-token' | 'oauth' | null | undefined
  apiBaseUrl?: string | null | undefined
  // @deprecated ; use apiToken. when loading a config, if this prop exists it
  //               is deleted and set to apiToken instead, and then persisted.
  //               should only happen once for legacy users.
  apiKey?: string | null | undefined
  apiProxy?: string | null | undefined
  apiToken?: string | null | undefined
  tokenSource?: TokenSource | undefined
  defaultOrg?: string | undefined
  enforcedOrgs?: string[] | readonly string[] | null | undefined
  skipAskToPersistDefaultOrg?: boolean | undefined
  // Convenience alias for defaultOrg.
  org?: string | undefined
}

const CONFIG_FILE_MODE = 0o600

const SETTINGS_DIR_MODE = 0o700

const sensitiveConfigKeyLookup: Set<keyof LocalConfig> = new Set([
  CONFIG_KEY_API_TOKEN,
  'apiKey',
  'tokenSource',
])

const supportedConfig: Map<keyof LocalConfig, string> = new Map([
  [CONFIG_KEY_API_BASE_URL, 'Base URL of the Socket API endpoint'],
  [CONFIG_KEY_API_PROXY, 'A proxy through which to access the Socket API'],
  [
    CONFIG_KEY_API_TOKEN,
    'The Socket API token required to access most Socket API endpoints',
  ],
  [
    CONFIG_KEY_DEFAULT_ORG,
    'The default org slug to use; usually the org your Socket API token has access to. When set, all orgSlug arguments are implied to be this value.',
  ],
  [
    CONFIG_KEY_ENFORCED_ORGS,
    'Orgs in this list have their security policies enforced on this machine',
  ],
  [
    'skipAskToPersistDefaultOrg',
    'This flag prevents the Socket CLI from asking you to persist the org slug when you selected one interactively',
  ],
  [CONFIG_KEY_ORG, 'Alias for defaultOrg'],
])

const supportedConfigEntries = [...supportedConfig.entries()].sort((a, b) =>
  naturalCompare(a[0], b[0]),
)
const supportedConfigKeys = supportedConfigEntries.map(p => p[0])

function ensureSettingsDirSync(dirPath: string): void {
  mkdirSync(dirPath, { mode: SETTINGS_DIR_MODE, recursive: true })
}

function hasNonOwnerPermissions(mode: number): boolean {
  return (mode & 0o077) !== 0
}

// Older installs may have left settings readable by other local users.
export function restrictSavedConfig(
  settings: string,
  configFile: string,
): void {
  if (process.platform === 'win32') {
    return
  }
  const uid = process.geteuid?.()
  if (!uid) {
    return
  }
  // Check the directory first so we never descend into a linked settings dir.
  for (const target of [settings, configFile]) {
    try {
      const info = lstatSync(target, { throwIfNoEntry: false })
      if (
        !info ||
        info.uid !== uid ||
        !(target === settings ? info.isDirectory() : info.isFile())
      ) {
        return
      }
      if (!hasNonOwnerPermissions(info.mode)) {
        continue
      }
      // Change only the inode we checked, even if the path was replaced.
      const fd = openSync(
        target,
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
      )
      try {
        const opened = fstatSync(fd)
        if (
          opened.dev !== info.dev ||
          opened.ino !== info.ino ||
          opened.uid !== uid
        ) {
          return
        }
        const ownerPermissions = opened.mode & 0o700
        fchmodSync(fd, ownerPermissions)
      } finally {
        closeSync(fd)
      }
    } catch (error) {
      debugFn(
        'notice',
        target,
        isErrnoException(error) ? error.code : 'UNKNOWN',
      )
      return
    }
  }
}

function getConfigValues(): LocalConfig {
  if (_cachedConfig === undefined) {
    // Order: env var > --config flag > file
    _cachedConfig = {} as LocalConfig
    // Startup can read settings before the command parser applies overrides.
    const override = process.env['SOCKET_CLI_CONFIG']?.trim()
    if (override) {
      overrideCachedConfig(override)
      return _cachedConfig
    }
    const { socketAppDataPath } = constants
    if (socketAppDataPath) {
      const configFilePath = path.join(socketAppDataPath, 'config.json')
      restrictSavedConfig(socketAppDataPath, configFilePath)
      const raw = safeReadFileSync(configFilePath)
      if (raw) {
        try {
          Object.assign(
            _cachedConfig,
            JSON.parse(
              Buffer.from(
                Buffer.isBuffer(raw) ? raw.toString('utf8') : raw,
                'base64',
              ).toString(),
            ),
          )
          debugConfig(configFilePath, true)
        } catch (e) {
          logger.warn(`Failed to parse config at ${configFilePath}`)
          debugConfig(configFilePath, false, e)
        }
        // Normalize apiKey to apiToken and persist it.
        // This is a one time migration per user.
        if (_cachedConfig['apiKey']) {
          const token = _cachedConfig['apiToken'] || _cachedConfig['apiKey']
          delete _cachedConfig['apiKey']
          _cachedConfig.apiToken = token
          // A read-only file can still be used until the next settings write.
          try {
            persistLocalConfig(_cachedConfig, true)
          } catch (error) {
            debugFn(
              'notice',
              'Could not migrate the saved API key',
              errorMessage(error),
            )
          }
        }
      } else {
        ensureSettingsDirSync(socketAppDataPath)
      }
    }
  }
  return _cachedConfig
}

function normalizeConfigKey(
  key: keyof LocalConfig,
): CResult<keyof LocalConfig> {
  // Note: apiKey was the old name of the token. When we load a config with
  //       property apiKey, we'll copy that to apiToken and delete the old property.
  // We added `org` as a convenience alias for `defaultOrg`
  const normalizedKey =
    key === 'apiKey'
      ? CONFIG_KEY_API_TOKEN
      : key === CONFIG_KEY_ORG
        ? CONFIG_KEY_DEFAULT_ORG
        : key
  if (
    normalizedKey !== CONFIG_KEY_AUTH_TYPE &&
    !isSupportedConfigKey(normalizedKey)
  ) {
    return {
      ok: false,
      message: `Invalid config key: ${normalizedKey}`,
      data: undefined,
    }
  }
  return { ok: true, data: normalizedKey }
}

export type FoundSocketYml = {
  path: string
  parsed: SocketYml
}

function writeConfigFileSync(
  filePath: string,
  content: string,
  atomic = process.platform !== 'win32',
): void {
  if (!atomic) {
    writeFileSync(filePath, content)
    return
  }
  // Keep the owner-only replacement in a unique directory beside the config
  // so renaming it over the original is atomic.
  const tempDir = mkdtempSync(`${filePath}.`)
  const tempPath = path.join(tempDir, path.basename(filePath))
  try {
    writeFileSync(tempPath, content, { flag: 'wx', mode: CONFIG_FILE_MODE })
    renameSync(tempPath, filePath)
  } finally {
    rmSync(tempDir, { force: true, recursive: true })
  }
}

export function findSocketYmlSync(
  dir = process.cwd(),
): CResult<FoundSocketYml | undefined> {
  let prevDir = null
  while (dir !== prevDir) {
    let ymlPath = path.join(dir, SOCKET_YML)
    let yml = safeReadFileSync(ymlPath)
    if (yml === undefined) {
      ymlPath = path.join(dir, SOCKET_YAML)
      yml = safeReadFileSync(ymlPath)
    }
    if (typeof yml === 'string') {
      try {
        return {
          ok: true,
          data: {
            path: ymlPath,
            parsed: parseSocketConfig(yml),
          },
        }
      } catch (e) {
        debugFn('error', `Failed to parse config file: ${ymlPath}`)
        debugDir('error', e)
        return {
          ok: false,
          message: `Found file but was unable to parse ${ymlPath}`,
          cause: errorMessage(e),
        }
      }
    }
    prevDir = dir
    dir = path.join(dir, '..')
  }
  return { ok: true, data: undefined }
}

export function getConfigValue<Key extends keyof LocalConfig>(
  key: Key,
): CResult<LocalConfig[Key]> {
  const localConfig = getConfigValues()
  const keyResult = normalizeConfigKey(key)
  if (!keyResult.ok) {
    return keyResult
  }
  return { ok: true, data: localConfig[keyResult.data as Key] }
}

// This version squashes errors, returning undefined instead.
// Should be used when we can reasonably predict the call can't fail.
export function getConfigValueOrUndef<Key extends keyof LocalConfig>(
  key: Key,
): LocalConfig[Key] | undefined {
  const localConfig = getConfigValues()
  const keyResult = normalizeConfigKey(key)
  if (!keyResult.ok) {
    return undefined
  }
  return localConfig[keyResult.data as Key]
}

// Ensure export because dist/utils.js is required in src/constants.mts.
// eslint-disable-next-line n/exports-style
if (typeof exports === 'object' && exports !== null) {
  // eslint-disable-next-line n/exports-style
  exports.getConfigValueOrUndef = getConfigValueOrUndef
}

export function getSupportedConfigEntries() {
  return [...supportedConfigEntries]
}

export function getSupportedConfigKeys() {
  return [...supportedConfigKeys]
}

export function isConfigFromFlag() {
  return _configFromFlag
}

export function isSensitiveConfigKey(key: string): key is keyof LocalConfig {
  return sensitiveConfigKeyLookup.has(key as keyof LocalConfig)
}

export function isSupportedConfigKey(key: string): key is keyof LocalConfig {
  return supportedConfig.has(key as keyof LocalConfig)
}

let _cachedConfig: LocalConfig | undefined
// When using --config or SOCKET_CLI_CONFIG, do not persist the config.
let _configFromFlag = false

export function loadSocketConfig(dir: string): SocketYml | undefined {
  const result = findSocketYmlSync(dir)
  return result.ok ? result.data?.parsed : undefined
}

/**
 * Reset config cache for testing purposes.
 * This allows tests to start with a fresh config state.
 * @internal
 */
export function resetConfigForTesting(): void {
  _cachedConfig = undefined
  _configFromFlag = false
}

export function overrideCachedConfig(jsonConfig: unknown): CResult<undefined> {
  debugFn('notice', 'override: full config (not stored)')

  let config
  try {
    config = JSON.parse(String(jsonConfig))
    if (!config || typeof config !== 'object') {
      // `null` is valid json, so are primitive values.
      // They're not valid config objects :)
      return {
        ok: false,
        message: 'Could not parse Config as JSON',
        cause:
          "Could not JSON parse the config override. Make sure it's a proper JSON object (double-quoted keys and strings, no unquoted `undefined`) and try again.",
      }
    }
  } catch {
    // Force set an empty config to prevent accidentally using system settings.
    _cachedConfig = {} as LocalConfig
    _configFromFlag = true

    return {
      ok: false,
      message: 'Could not parse Config as JSON',
      cause:
        "Could not JSON parse the config override. Make sure it's a proper JSON object (double-quoted keys and strings, no unquoted `undefined`) and try again.",
    }
  }

  // @ts-ignore Override an illegal object.
  _cachedConfig = config as LocalConfig
  _configFromFlag = true

  // Normalize apiKey to apiToken.
  if (_cachedConfig['apiKey']) {
    if (_cachedConfig['apiToken']) {
      logger.warn(
        'Note: The config override had both apiToken and apiKey. Using the apiToken value. Remove the apiKey to get rid of this message.',
      )
    } else {
      _cachedConfig['apiToken'] = _cachedConfig['apiKey']
    }
    delete _cachedConfig['apiKey']
  }

  return { ok: true, data: undefined }
}

export function overrideConfigApiToken(apiToken: unknown) {
  debugFn('notice', 'override: Socket API token (not stored)')
  if (apiToken === undefined) {
    // SOCKET_CLI_NO_API_TOKEN: operate with no token and lock the config to
    // read-only so nothing is persisted for this run.
    _cachedConfig = {}
    _configFromFlag = true
    return
  }
  // A token supplied via env (SOCKET_CLI_API_TOKEN / SOCKET_SECURITY_API_TOKEN)
  // overrides authentication only. getDefaultApiToken() reads it straight from
  // the environment, so we intentionally do NOT inject it into the cached config
  // and do NOT mark the config read-only: unrelated keys (e.g. defaultOrg) can
  // still be saved with `socket config set`, while the env token never reaches
  // disk because it never enters the persisted cache.
}

let _pendingSave = false
export function updateConfigValue<Key extends keyof LocalConfig>(
  configKey: keyof LocalConfig,
  value: LocalConfig[Key],
): CResult<undefined | string> {
  const localConfig = getConfigValues()
  const keyResult = normalizeConfigKey(configKey)
  if (!keyResult.ok) {
    return keyResult
  }
  const key: Key = keyResult.data as Key
  // Implicitly deleting when serializing.
  let wasDeleted = value === undefined
  if (key === 'skipAskToPersistDefaultOrg') {
    if (value === 'true' || value === 'false') {
      localConfig['skipAskToPersistDefaultOrg'] = value === 'true'
    } else {
      delete localConfig['skipAskToPersistDefaultOrg']
      wasDeleted = true
    }
  } else {
    if (value === 'undefined' || value === 'true' || value === 'false') {
      logger.warn(
        `Note: The value is set to "${value}", as a string (!). Use \`socket config unset\` to reset a key.`,
      )
    }
    localConfig[key] = value
  }
  if (_configFromFlag) {
    return {
      ok: true,
      message: `Config key '${key}' was ${wasDeleted ? 'deleted' : `updated`}`,
      data:
        'The active config is read-only because it was fully overridden by the ' +
        '--config flag, SOCKET_CLI_CONFIG, or SOCKET_CLI_NO_API_TOKEN. Remove ' +
        'the override to save changes to disk.',
    }
  }

  if (!_pendingSave) {
    _pendingSave = true
    process.nextTick(() => {
      _pendingSave = false
      // Capture the config state at write time, not at schedule time.
      // This ensures all updates in the same tick are included.
      persistLocalConfig(localConfig)
    })
  }

  return {
    ok: true,
    message: `Config key '${key}' was ${wasDeleted ? 'deleted' : `updated`}`,
    data: undefined,
  }
}

export function getSavedTokenSource(): TokenSource | undefined {
  const config = getConfigValues()
  return !_configFromFlag && config.authType === 'external-token'
    ? config.tokenSource
    : undefined
}

type LoginSettings = Pick<
  LocalConfig,
  'apiBaseUrl' | 'apiProxy' | 'apiToken' | 'defaultOrg' | 'enforcedOrgs'
>

export function saveTokenSource(
  source: TokenSource,
  settings: Pick<LocalConfig, 'apiBaseUrl' | 'apiProxy' | 'defaultOrg'> & {
    enforcedOrgs: string[]
  },
): void {
  writeSavedLogin({
    ...settings,
    apiToken: null,
    authType: 'external-token',
    tokenSource: source,
  })
}

export function replaceSavedTokenSource(
  authType: 'api-token' | 'oauth' | null,
  settings: LoginSettings,
): void {
  writeSavedLogin({ ...settings, authType, tokenSource: undefined })
}

function writeSavedLogin(
  settings: LoginSettings & Pick<LocalConfig, 'authType' | 'tokenSource'>,
): void {
  const config = getConfigValues()
  if (_configFromFlag || !constants.socketAppDataPath) {
    throw new Error('Remove the config override before saving a Socket login.')
  }
  const next = { ...config, ...settings }
  persistLocalConfig(next, true)
  Object.assign(config, next)
}

function persistLocalConfig(config: LocalConfig, atomic?: boolean): void {
  const { socketAppDataPath } = constants
  if (!socketAppDataPath) {
    return
  }
  ensureSettingsDirSync(socketAppDataPath)
  const configFilePath = path.join(socketAppDataPath, 'config.json')
  const existingRaw = safeReadFileSync(configFilePath)
  const editor = new EditableJson()
  if (existingRaw !== undefined) {
    try {
      editor.fromJSON(Buffer.from(existingRaw.toString(), 'base64').toString())
    } catch {
      // Use default formatting when the saved config is unreadable.
    }
  }
  writeConfigFileSync(
    configFilePath,
    Buffer.from(editor.stringify({ ...config })).toString('base64'),
    atomic,
  )
}
