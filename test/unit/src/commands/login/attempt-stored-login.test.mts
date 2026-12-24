import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { attemptStoredLogin } from '../../../../../src/commands/login/attempt-stored-login.mts'
import { resetConfigForTesting } from '../../../../../src/utils/config.mts'

const state = vi.hoisted(() => ({
  directory: '',
  disabled: false,
  overrideToken: '',
  sdk: vi.fn(),
  fetchOrganization: vi.fn(),
  confirm: vi.fn(),
  select: vi.fn(),
  password: vi.fn(),
  readStoredToken: vi.fn(),
  readTokenInput: vi.fn(),
  saveKeychainToken: vi.fn(),
  removeKeychainToken: vi.fn(),
  logoutOAuth: vi.fn(),
  warn: vi.fn(),
  success: vi.fn(),
}))

vi.mock('../../../../../src/constants.mts', async original => {
  const constants =
    await original<typeof import('../../../../../src/constants.mts')>()
  return {
    ...constants,
    default: new Proxy(constants.default, {
      get(target, key, receiver) {
        if (key === 'socketAppDataPath') {
          return state.directory
        }
        if (key === 'ENV') {
          return {
            ...Reflect.get(target, key, receiver),
            SOCKET_CLI_API_TOKEN: state.overrideToken,
            SOCKET_CLI_NO_API_TOKEN: state.disabled,
          }
        }
        return Reflect.get(target, key, receiver)
      },
    }),
  }
})
vi.mock('../../../../../src/utils/sdk.mts', () => ({
  getDefaultApiBaseUrl: () => undefined,
  getDefaultProxyUrl: () => undefined,
  setupSdk: state.sdk,
}))
vi.mock(
  '../../../../../src/commands/organization/fetch-organization-list.mts',
  () => ({
    fetchOrganization: state.fetchOrganization,
  }),
)
vi.mock('../../../../../src/utils/prompts.mts', () => ({
  confirm: state.confirm,
  select: state.select,
  password: state.password,
}))
vi.mock('../../../../../src/utils/token-store.mts', async original => ({
  ...(await original<
    typeof import('../../../../../src/utils/token-store.mts')
  >()),
  readStoredToken: state.readStoredToken,
  readTokenInput: state.readTokenInput,
  saveKeychainToken: state.saveKeychainToken,
  removeKeychainToken: state.removeKeychainToken,
}))
vi.mock('../../../../../src/utils/oauth.mts', () => ({
  logoutOAuth: state.logoutOAuth,
}))
vi.mock('../../../../../src/utils/logger.mts', async original => ({
  ...(await original<typeof import('../../../../../src/utils/logger.mts')>()),
  logger: { warn: state.warn, success: state.success },
}))

const org = { id: 'allowed', name: 'Work', slug: 'work', plan: 'enterprise' }
const reference = 'op://Work/Socket/password'
const vault = { provider: '1password', reference } as const
const previousKeychain = {
  provider: 'keychain',
  reference: '00000000-0000-4000-8000-000000000001',
  apiOrigin: 'https://api.socket.dev',
}
const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
let configPath: string

function useTty(value: boolean) {
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value })
}

function writeConfig(config: Record<string, unknown>) {
  writeFileSync(
    configPath,
    Buffer.from(JSON.stringify(config)).toString('base64'),
  )
  resetConfigForTesting()
}

function readConfig(): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(readFileSync(configPath, 'utf8'), 'base64').toString(),
  )
}

function setOrgs(...organizations: Array<Partial<typeof org>>) {
  state.fetchOrganization.mockResolvedValue({
    ok: true,
    data: { organizations },
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  state.directory = mkdtempSync(path.join(os.tmpdir(), 'socket-stored-login-'))
  configPath = path.join(state.directory, 'config.json')
  state.disabled = false
  state.overrideToken = ''
  state.sdk.mockResolvedValue({ ok: true, data: {} })
  state.readStoredToken.mockResolvedValue('test-token')
  state.readTokenInput.mockResolvedValue('test-token')
  state.password.mockResolvedValue('test-token')
  state.logoutOAuth.mockResolvedValue({})
  setOrgs(org)
  writeConfig({
    authType: 'api-token',
    apiToken: 'old-token',
    enforcedOrgs: ['stale'],
  })
  Object.defineProperty(process, 'platform', {
    ...platformDescriptor,
    value: 'darwin',
  })
  useTty(false)
})

afterEach(() => {
  Object.defineProperty(process, 'platform', platformDescriptor)
  if (ttyDescriptor) {
    Object.defineProperty(process.stdin, 'isTTY', ttyDescriptor)
  } else {
    Reflect.deleteProperty(process.stdin, 'isTTY')
  }
  vi.unstubAllEnvs()
  resetConfigForTesting()
  rmSync(path.dirname(configPath), { recursive: true, force: true })
})

it.each([true, false])(
  'updates enforced orgs after a single-org choice of %s',
  async enforce => {
    state.confirm.mockResolvedValue(enforce)
    await attemptStoredLogin({ ...vault, interactive: true })
    expect(readConfig()).toMatchObject({
      authType: 'external-token',
      apiToken: null,
      defaultOrg: 'work',
      tokenSource: { ...vault, apiOrigin: 'https://api.socket.dev' },
      enforcedOrgs: enforce ? ['allowed'] : [],
    })
  },
)

it.each(['other', ''])(
  'saves the selected org from several choices (%s)',
  async id => {
    setOrgs(org, { ...org, id: 'other', name: undefined })
    state.select.mockResolvedValue(id)
    await attemptStoredLogin({ ...vault, interactive: true })
    expect(readConfig()['enforcedOrgs']).toEqual(id ? [id] : [])
  },
)

it.each([1, 2])(
  'keeps the previous login when the %s-org prompt is canceled',
  async count => {
    if (count === 2) {
      setOrgs(org, { ...org, id: 'other' })
    }
    await expect(
      attemptStoredLogin({ ...vault, interactive: true }),
    ).rejects.toThrow('Socket login canceled')
    expect(readConfig()).toMatchObject({
      apiToken: 'old-token',
      enforcedOrgs: ['stale'],
    })
  },
)

it('clears old enforcement when there are no enterprise orgs', async () => {
  setOrgs({ ...org, plan: 'free' })
  await attemptStoredLogin({ ...vault, interactive: true })
  expect(readConfig()['enforcedOrgs']).toEqual([])
  expect(state.confirm).not.toHaveBeenCalled()
})

it('keeps only still-allowed rules when prompts are off', async () => {
  writeConfig({ enforcedOrgs: ['allowed', 'stale', 'free-org'] })
  setOrgs(org, { ...org, id: 'free-org', plan: 'free' })
  await attemptStoredLogin({ ...vault, interactive: false })
  expect(readConfig()['enforcedOrgs']).toEqual(['allowed'])
  expect(state.confirm).not.toHaveBeenCalled()
  expect(state.select).not.toHaveBeenCalled()
})

it('keeps an allowed org saved as a single ID by config set', async () => {
  writeConfig({ enforcedOrgs: 'allowed' })
  await attemptStoredLogin({ ...vault, interactive: false })
  expect(readConfig()['enforcedOrgs']).toEqual(['allowed'])
})

it('keeps enterprise orgs saved by slug through config auto', async () => {
  writeConfig({ enforcedOrgs: ['work', 'stale', 'free'] })
  setOrgs(org, { ...org, id: 'free-id', slug: 'free', plan: 'free' })
  await attemptStoredLogin({ ...vault, interactive: false })
  expect(readConfig()['enforcedOrgs']).toEqual(['allowed'])
})

it('skips the org prompt for a piped Keychain token', async () => {
  await attemptStoredLogin({ provider: 'keychain', interactive: true })
  expect(state.readTokenInput).toHaveBeenCalledOnce()
  expect(state.confirm).not.toHaveBeenCalled()
  expect(state.saveKeychainToken).toHaveBeenCalledOnce()
  expect(readConfig()['enforcedOrgs']).toEqual([])
})

it('asks for the org after reading a token from a terminal', async () => {
  useTty(true)
  state.confirm.mockResolvedValue(true)
  await attemptStoredLogin({ provider: 'keychain', interactive: true })
  expect(state.password).toHaveBeenCalledOnce()
  expect(readConfig()['enforcedOrgs']).toEqual(['allowed'])
})

it.each([
  [false, 'turn on terminal prompts'],
  [true, 'Socket login canceled'],
])(
  'leaves Keychain alone when terminal login cannot continue',
  async (interactive, error) => {
    useTty(true)
    state.password.mockResolvedValueOnce(undefined)
    await expect(
      attemptStoredLogin({ provider: 'keychain', interactive }),
    ).rejects.toThrow(error)
    expect(state.saveKeychainToken).not.toHaveBeenCalled()
  },
)

it.each(['no-directory', 'override', 'no-token'])(
  'rejects writes in %s mode',
  async mode => {
    if (mode === 'no-directory') {
      state.directory = ''
    }
    if (mode === 'override') {
      vi.stubEnv('SOCKET_CLI_CONFIG', '{}')
    }
    if (mode === 'no-token') {
      state.disabled = true
    }
    await expect(
      attemptStoredLogin({ ...vault, interactive: false }),
    ).rejects.toThrow('Remove the config override')
    expect(state.readStoredToken).not.toHaveBeenCalled()
  },
)

it('requires a Mac for Keychain', async () => {
  Object.defineProperty(process, 'platform', {
    ...platformDescriptor,
    value: 'linux',
  })
  await expect(
    attemptStoredLogin({ provider: 'keychain', interactive: false }),
  ).rejects.toThrow('Keychain login needs macOS')
})

it('keeps the old login and explains how to replace a retired vault token', async () => {
  const cause =
    'This API token no longer works. Run `socket login` or replace SOCKET_CLI_API_TOKEN.'
  state.sdk.mockResolvedValueOnce({ ok: false, cause })
  await expect(
    attemptStoredLogin({ ...vault, interactive: false }),
  ).rejects.toThrow(cause)
  expect(state.fetchOrganization).not.toHaveBeenCalled()
  expect(readConfig()['apiToken']).toBe('old-token')
})

it.each(['sdk', 'orgs'])(
  'keeps the old login after a failed %s check',
  async step => {
    const check = step === 'sdk' ? state.sdk : state.fetchOrganization
    check.mockResolvedValueOnce({ ok: false })
    await expect(
      attemptStoredLogin({ ...vault, interactive: false }),
    ).rejects.toThrow('Socket could not verify the token')
    expect(readConfig()['apiToken']).toBe('old-token')
  },
)

it.each([false, true])(
  'tries to remove a new Keychain item after a failed save (delete fails: %s)',
  async failed => {
    state.saveKeychainToken.mockImplementationOnce(async () => {
      rmSync(path.dirname(configPath), { recursive: true })
      writeFileSync(path.dirname(configPath), 'block the config directory')
    })
    if (failed) {
      state.removeKeychainToken.mockRejectedValueOnce(new Error('locked'))
    }
    await expect(
      attemptStoredLogin({ provider: 'keychain', interactive: false }),
    ).rejects.toThrow('Your old login was kept')
    expect(state.removeKeychainToken).toHaveBeenCalledOnce()
    expect(state.warn).toHaveBeenCalledTimes(failed ? 1 : 0)
  },
)

it('reports a failed config write for a vault without deleting it', async () => {
  state.fetchOrganization.mockImplementationOnce(async () => {
    rmSync(path.dirname(configPath), { recursive: true })
    writeFileSync(path.dirname(configPath), 'block the config directory')
    return { ok: true, data: { organizations: [org] } }
  })
  await expect(
    attemptStoredLogin({ ...vault, interactive: false }),
  ).rejects.toThrow('Your old login was kept')
  expect(state.removeKeychainToken).not.toHaveBeenCalled()
})

it.each([['warning'], ['throw'], ['ok']])(
  'cleans up replaced sign-in state when revocation returns %s',
  async outcome => {
    writeConfig({ authType: 'external-token', tokenSource: previousKeychain })
    state.overrideToken = 'env-token'
    if (outcome === 'warning') {
      state.logoutOAuth.mockResolvedValueOnce({ warning: 'unconfirmed' })
    }
    if (outcome === 'throw') {
      state.logoutOAuth.mockRejectedValueOnce(new Error('busy'))
    }
    if (outcome === 'ok') {
      state.removeKeychainToken.mockRejectedValueOnce(new Error('locked'))
    }
    await attemptStoredLogin({
      ...vault,
      interactive: false,
      apiBaseUrl: 'https://example.test/v0/',
      apiProxy: 'http://proxy.test',
    })
    expect(state.removeKeychainToken).toHaveBeenCalledWith(
      previousKeychain.reference,
    )
    expect(state.logoutOAuth).toHaveBeenCalledWith(state.directory, {
      apiProxy: 'http://proxy.test',
    })
    expect(state.warn).toHaveBeenCalledWith(
      'This session still uses SOCKET_CLI_API_TOKEN.',
    )
    expect(state.warn).toHaveBeenCalledWith(
      outcome === 'ok'
        ? 'Remove the old Socket CLI item in Keychain Access.'
        : 'The previous browser sign-in could not be removed.',
    )
    expect(readConfig()['tokenSource']).toMatchObject({
      apiOrigin: 'https://example.test',
    })
  },
)

it('can enforce an enterprise org that has no display name', async () => {
  setOrgs({ ...org, name: undefined })
  state.confirm.mockResolvedValue(true)
  await attemptStoredLogin({ ...vault, interactive: true })
  expect(readConfig()['enforcedOrgs']).toEqual(['allowed'])
  expect(state.confirm).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining(org.slug),
    }),
  )
})
