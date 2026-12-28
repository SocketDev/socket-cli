import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mocks } = vi.hoisted(() => {
  const config: Record<string, unknown> = {}
  return {
    mocks: {
      config,
      native: vi.fn(() => false),
      showLogin: vi.fn(),
      beginOAuthLogin: vi.fn(),
      confirm: vi.fn(),
      fetchOrganization: vi.fn(),
      getDefaultProxyUrl: vi.fn(() => 'http://proxy.example.test:8080'),
      getDefaultApiBaseUrl: vi.fn(() => 'https://api.socket.dev/v0/'),
      getEnterpriseOrgs: vi.fn(() => []),
      getOrgSlugs: vi.fn((orgs: Array<{ slug: string }>) =>
        orgs.map(org => org.slug),
      ),
      isConfigFromFlag: vi.fn(() => false),
      logger: {
        fail: vi.fn(),
        log: vi.fn(),
        success: vi.fn(),
        warn: vi.fn(),
      },
      logoutOAuth: vi.fn(),
      password: vi.fn(),
      saveOAuthCredentials: vi.fn(),
      replaceSavedTokenSource: vi.fn(),
      removeReplacedKeychainToken: vi.fn(),
      select: vi.fn(),
      setupSdk: vi.fn(),
      setupTabCompletion: vi.fn(),
      updateConfigValue: vi.fn((key: string, value: unknown) => {
        config[key] = value
        return { ok: true }
      }),
      applyLogin: vi.fn(),
    },
  }
})

vi.mock('../../../../../src/build-target.mts', () => ({
  isSeaBuild: mocks.native,
}))
vi.mock('../../../../../src/sea/runtime.mts', () => ({ isSea: mocks.native }))
vi.mock('../../../../../src/utils/terminal/session.mts', () => ({
  canUseNativeUi: mocks.native,
}))
vi.mock('../../../../../src/sea/native-ui.mts', () => ({
  withNativeUi: (use: (ui: { showLogin: typeof mocks.showLogin }) => unknown) =>
    use({ showLogin: mocks.showLogin }),
}))
vi.mock('../../../../../src/utils/arrays.mts', () => ({
  joinAnd: (values: string[]) => values.join(', '),
}))
vi.mock('../../../../../src/utils/logger.mts', () => ({ logger: mocks.logger }))
vi.mock('../../../../../src/utils/prompts.mts', () => ({
  confirm: mocks.confirm,
  promptSignal: new AbortController().signal,
  password: mocks.password,
  select: mocks.select,
}))
vi.mock('../../../../../src/commands/login/apply-login.mts', () => ({
  applyLogin: mocks.applyLogin,
  removeReplacedKeychainToken: mocks.removeReplacedKeychainToken,
}))
vi.mock('../../../../../src/utils/oauth.mts', () => ({
  OAUTH_ISSUER: 'https://api.socket.dev',
  beginOAuthLogin: mocks.beginOAuthLogin,
  logoutOAuth: mocks.logoutOAuth,
  saveOAuthCredentials: mocks.saveOAuthCredentials,
}))
vi.mock('../../../../../src/constants.mts', () => ({
  default: {
    ENV: {
      SOCKET_CLI_API_BASE_URL: 'https://api.socket.dev/v0/',
      SOCKET_CLI_API_TOKEN: '',
    },
    socketAppDataPath: '/tmp/socket-oauth-login-test',
  },
  CONFIG_KEY_API_BASE_URL: 'apiBaseUrl',
  CONFIG_KEY_API_PROXY: 'apiProxy',
  CONFIG_KEY_API_TOKEN: 'apiToken',
  CONFIG_KEY_AUTH_TYPE: 'authType',
  CONFIG_KEY_DEFAULT_ORG: 'defaultOrg',
  CONFIG_KEY_ENFORCED_ORGS: 'enforcedOrgs',
}))
vi.mock('../../../../../src/utils/config.mts', () => ({
  getConfigValueOrUndef: (key: string) => mocks.config[key],
  getSavedTokenSource: () =>
    mocks.config['authType'] === 'external-token' && !mocks.isConfigFromFlag()
      ? mocks.config['tokenSource']
      : undefined,
  replaceSavedTokenSource: mocks.replaceSavedTokenSource,
  isConfigFromFlag: mocks.isConfigFromFlag,
  updateConfigValue: mocks.updateConfigValue,
}))
vi.mock('../../../../../src/utils/fail-msg-with-badge.mts', () => ({
  failMsgWithBadge: (message: string, cause?: string) =>
    `${message} ${cause ?? ''}`,
}))
vi.mock('../../../../../src/utils/organization.mts', () => ({
  getEnterpriseOrgs: mocks.getEnterpriseOrgs,
  getOrgSlugs: mocks.getOrgSlugs,
}))
vi.mock('../../../../../src/utils/sdk.mts', () => ({
  getDefaultApiBaseUrl: mocks.getDefaultApiBaseUrl,
  getDefaultProxyUrl: mocks.getDefaultProxyUrl,
  setupSdk: mocks.setupSdk,
}))
vi.mock('../../../../../src/utils/terminal-link.mts', () => ({
  socketDocsLink: (_path: string, label: string) => label,
}))
vi.mock('../../../../../src/commands/install/setup-tab-completion.mts', () => ({
  setupTabCompletion: mocks.setupTabCompletion,
}))
vi.mock(
  '../../../../../src/commands/organization/fetch-organization-list.mts',
  () => ({
    fetchOrganization: mocks.fetchOrganization,
  }),
)

import { attemptLogin } from '../../../../../src/commands/login/attempt-login.mts'

const credentials = {
  version: 1 as const,
  issuer: 'https://api.socket.dev',
  resource: 'https://mcp.socket.dev/',
  apiOrigin: 'https://api.socket.dev',
  clientId: 'public-client',
  accessToken: 'oauth-access-token',
  refreshToken: 'oauth-refresh-token',
  expiresAt: Date.now() + 60_000,
  scopes: ['packages:list', 'alerts:list', 'threat-feed:list'],
  tokenEndpoint: 'https://api.socket.dev/v1/oauth2/token',
}

describe('attemptLogin', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    Object.keys(mocks.config).forEach(key => delete mocks.config[key])
    mocks.isConfigFromFlag.mockReturnValue(false)
    mocks.getDefaultApiBaseUrl.mockReturnValue('https://api.socket.dev/v0/')
    mocks.beginOAuthLogin.mockResolvedValue(credentials)
    mocks.logoutOAuth.mockResolvedValue({ revoked: true })
    mocks.setupSdk.mockResolvedValue({ ok: true, data: { sdk: true } })
    mocks.fetchOrganization.mockResolvedValue({
      ok: true,
      data: { organizations: [{ slug: 'acme', plan: 'free' }] },
    })
    mocks.select.mockImplementation(({ message }) =>
      message === 'Access level?' ? 'read' : false,
    )
    mocks.password.mockResolvedValue('legacy-api-token')
    mocks.setupTabCompletion.mockResolvedValue({ ok: true })
    mocks.confirm.mockResolvedValue(false)
    mocks.getEnterpriseOrgs.mockReturnValue([])
    mocks.getOrgSlugs.mockImplementation((orgs: Array<{ slug: string }>) =>
      orgs.map(org => org.slug),
    )
    mocks.updateConfigValue.mockImplementation(
      (key: string, value: unknown) => {
        mocks.config[key] = value
        return { ok: true }
      },
    )
  })

  it('requests scans only when explicitly chosen and saves after organization validation', async () => {
    mocks.select.mockResolvedValueOnce('scan')
    await attemptLogin(undefined, '')
    expect(mocks.select).toHaveBeenCalledWith({
      message: 'Access level?',
      choices: [
        {
          name: 'Read alerts, packages, and threats',
          value: 'read',
          description: 'socket package score, socket threat-feed',
        },
        {
          name: 'Upload and compare scans',
          value: 'scan',
          description: 'socket scan create, socket scan diff, socket ci',
        },
      ],
    })

    expect(mocks.beginOAuthLogin).toHaveBeenCalledWith(
      expect.objectContaining({ openBrowser: true, scanAccess: true }),
    )
    expect(mocks.setupSdk).toHaveBeenCalledWith({
      apiBaseUrl: 'https://api.socket.dev/v0/',
      apiProxy: 'http://proxy.example.test:8080',
      apiToken: 'oauth-access-token',
    })
    expect(mocks.beginOAuthLogin).toHaveBeenCalledWith(
      expect.objectContaining({ apiProxy: 'http://proxy.example.test:8080' }),
    )
    expect(mocks.fetchOrganization).toHaveBeenCalled()
    expect(mocks.saveOAuthCredentials).toHaveBeenCalledWith(
      '/tmp/socket-oauth-login-test',
      credentials,
    )
    expect(mocks.updateConfigValue).toHaveBeenCalledWith('apiToken', null)
    expect(mocks.updateConfigValue).toHaveBeenCalledWith('authType', 'oauth')
    expect(mocks.logger.success).toHaveBeenCalledWith('Signed in to acme.')
    expect(mocks.logger.warn).not.toHaveBeenCalled()
    expect(mocks.applyLogin).not.toHaveBeenCalled()
  })

  it('omits scan access when read-only sign-in is requested', async () => {
    await attemptLogin(undefined, undefined)

    expect(mocks.beginOAuthLogin).toHaveBeenCalledWith(
      expect.objectContaining({ scanAccess: false }),
    )
    expect(mocks.logger.success).toHaveBeenCalledWith('Signed in to acme.')
    expect(mocks.logger.log).toHaveBeenCalledWith(
      'Change privileges. Run socket login again.',
    )
  })

  it('cancels before opening a browser or replacing credentials', async () => {
    mocks.select.mockResolvedValueOnce(undefined)
    await attemptLogin(undefined, undefined)
    expect(mocks.beginOAuthLogin).not.toHaveBeenCalled()
    expect(mocks.saveOAuthCredentials).not.toHaveBeenCalled()
    expect(mocks.logger.log).toHaveBeenCalledWith('Sign-in canceled.')
  })

  it('leaves both access selection and sign-in feedback to the native screen', async () => {
    mocks.native.mockReturnValue(true)
    mocks.showLogin.mockImplementationOnce((signIn, signal) =>
      signIn('scan', signal, vi.fn()),
    )
    await attemptLogin(undefined, undefined)
    expect(mocks.showLogin).toHaveBeenCalledOnce()
    expect(mocks.select).not.toHaveBeenCalled()
    expect(mocks.beginOAuthLogin).toHaveBeenCalledWith(
      expect.objectContaining({ scanAccess: true }),
    )
    expect(mocks.logger.success).not.toHaveBeenCalled()
    expect(mocks.saveOAuthCredentials).toHaveBeenCalledOnce()
  })

  it('does not save credentials after cancellation during organization validation', async () => {
    mocks.native.mockReturnValue(true)
    const controller = new AbortController()
    mocks.fetchOrganization.mockImplementationOnce(() => {
      controller.abort()
      return { ok: true, data: { organizations: [{ slug: 'acme' }] } }
    })
    mocks.showLogin.mockImplementationOnce(signIn =>
      signIn('read', controller.signal, vi.fn()),
    )
    await expect(attemptLogin(undefined, undefined)).rejects.toThrow()
    expect(mocks.saveOAuthCredentials).not.toHaveBeenCalled()
  })

  it('handles native cancellation and validation errors after closing the screen', async () => {
    mocks.native.mockReturnValue(true)
    mocks.showLogin
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ error: 'No access' })
    await attemptLogin(undefined, undefined)
    expect(mocks.logger.log).toHaveBeenCalledWith('Sign-in canceled.')
    await attemptLogin(undefined, undefined)
    expect(mocks.logger.fail).toHaveBeenCalledWith('No access')
    expect(mocks.saveOAuthCredentials).not.toHaveBeenCalled()
  })

  it.each([undefined, 'existing-api-token'])(
    'prints the manual sign-in link without opening a browser (saved token: %s)',
    async savedToken => {
      mocks.config['apiToken'] = savedToken
      const url = 'https://api.socket.dev/authorize'
      mocks.beginOAuthLogin.mockImplementationOnce(async options => {
        expect(options.openBrowser).toBe(false)
        expect(options.scanAccess).toBe(false)
        options.onAuthorizationUrl(url)
        expect(mocks.config['apiToken']).toBe(savedToken)
        expect(mocks.updateConfigValue).not.toHaveBeenCalled()
        return credentials
      })

      await attemptLogin(undefined, undefined, false, false)

      expect(mocks.select).not.toHaveBeenCalled()
      expect(mocks.logger.success).toHaveBeenCalledWith(
        'Signed in to acme (read).',
      )
      expect(mocks.logger.log).toHaveBeenCalledWith(
        'Open this link on this computer. Keep this command running:',
      )
      expect(mocks.logger.log).toHaveBeenCalledWith(url)
      const replacementWarning = 'Signing in will replace your saved API token.'
      if (savedToken) {
        expect(mocks.logger.warn).toHaveBeenCalledWith(replacementWarning)
      } else {
        expect(mocks.logger.warn).not.toHaveBeenCalledWith(replacementWarning)
      }
      expect(mocks.updateConfigValue).toHaveBeenCalledWith('authType', 'oauth')
    },
  )

  it('requires API-token login when the configured API URL is custom', async () => {
    mocks.getDefaultApiBaseUrl.mockReturnValue('https://custom.example/v0/')

    await expect(attemptLogin(undefined, undefined)).rejects.toThrow(
      'Use `socket login --api-token --api-base-url <url>` for a custom API URL.',
    )

    expect(mocks.beginOAuthLogin).not.toHaveBeenCalled()
  })

  it('keeps an existing API token unless the user explicitly switches modes', async () => {
    mocks.config['apiToken'] = 'existing-api-token'
    mocks.select.mockResolvedValueOnce('keep')

    await attemptLogin(undefined, undefined)

    expect(mocks.beginOAuthLogin).not.toHaveBeenCalled()
    expect(mocks.saveOAuthCredentials).not.toHaveBeenCalled()
    expect(mocks.config['apiToken']).toBe('existing-api-token')
  })

  it('clears the old API token after a successful OAuth switch', async () => {
    mocks.config['apiToken'] = 'existing-api-token'
    mocks.select.mockResolvedValueOnce('oauth')

    await attemptLogin(undefined, undefined)

    expect(mocks.saveOAuthCredentials).toHaveBeenCalled()
    expect(mocks.updateConfigValue).toHaveBeenCalledWith('apiToken', null)
    expect(mocks.updateConfigValue).toHaveBeenCalledWith('authType', 'oauth')
  })

  describe('replacing a stored login', () => {
    const source = {
      provider: 'keychain',
      reference: 'keychain-account',
      apiOrigin: 'https://api.socket.dev',
    }

    beforeEach(() => {
      mocks.config['authType'] = 'external-token'
      mocks.config['tokenSource'] = source
    })

    it('offers to keep the stored login before opening a browser', async () => {
      mocks.select.mockResolvedValueOnce('keep')

      await attemptLogin(undefined, undefined)

      expect(mocks.beginOAuthLogin).not.toHaveBeenCalled()
      expect(mocks.replaceSavedTokenSource).not.toHaveBeenCalled()
    })

    it('warns before an unattended browser login replaces the stored token', async () => {
      mocks.beginOAuthLogin.mockImplementationOnce(async options => {
        options.onAuthorizationUrl('https://api.socket.dev/authorize')
        expect(mocks.removeReplacedKeychainToken).not.toHaveBeenCalled()
        return credentials
      })

      await attemptLogin(undefined, undefined, false, false)

      expect(mocks.logger.warn).toHaveBeenCalledWith(
        'Signing in will replace your saved API token.',
      )
      expect(mocks.replaceSavedTokenSource).toHaveBeenCalledWith('oauth', {
        apiBaseUrl: null,
        apiProxy: 'http://proxy.example.test:8080',
        apiToken: null,
        defaultOrg: 'acme',
      })
      expect(mocks.removeReplacedKeychainToken).toHaveBeenCalledWith(source)
      expect(
        mocks.replaceSavedTokenSource.mock.invocationCallOrder[0],
      ).toBeLessThan(
        mocks.removeReplacedKeychainToken.mock.invocationCallOrder[0]!,
      )
    })

    it('persists the legacy API token before deleting the stored item', async () => {
      mocks.select.mockResolvedValueOnce(false)

      await attemptLogin(undefined, undefined, true)

      expect(mocks.replaceSavedTokenSource).toHaveBeenCalledWith('api-token', {
        apiBaseUrl: undefined,
        apiProxy: 'http://proxy.example.test:8080',
        apiToken: 'legacy-api-token',
        defaultOrg: 'acme',
        enforcedOrgs: [],
      })
      expect(mocks.applyLogin).not.toHaveBeenCalled()
      expect(mocks.removeReplacedKeychainToken).toHaveBeenCalledWith(source)
      expect(
        mocks.replaceSavedTokenSource.mock.invocationCallOrder[0],
      ).toBeLessThan(
        mocks.removeReplacedKeychainToken.mock.invocationCallOrder[0]!,
      )
    })

    it('keeps the Keychain item if saving the browser login fails', async () => {
      mocks.select.mockResolvedValueOnce('oauth')
      mocks.replaceSavedTokenSource.mockImplementationOnce(() => {
        throw new Error('cannot save config')
      })

      await expect(attemptLogin(undefined, undefined)).rejects.toThrow(
        'cannot save config',
      )

      expect(mocks.removeReplacedKeychainToken).not.toHaveBeenCalled()
      expect(mocks.logger.success).not.toHaveBeenCalled()
    })
  })

  it('does not save or activate OAuth when organization validation returns no organizations', async () => {
    mocks.config['apiToken'] = 'existing-api-token'
    mocks.select.mockResolvedValueOnce('oauth')
    mocks.fetchOrganization.mockResolvedValueOnce({
      ok: true,
      data: { organizations: [] },
    })

    await attemptLogin(undefined, undefined)

    expect(mocks.saveOAuthCredentials).not.toHaveBeenCalled()
    expect(mocks.config['apiToken']).toBe('existing-api-token')
    expect(mocks.updateConfigValue).not.toHaveBeenCalledWith('apiToken', null)
    expect(mocks.updateConfigValue).not.toHaveBeenCalledWith(
      'authType',
      'oauth',
    )
    expect(mocks.logger.fail).toHaveBeenCalledWith(
      expect.stringContaining('no accessible organization'),
    )
  })

  it('uses the masked API-token path only when explicitly requested', async () => {
    mocks.config['authType'] = 'oauth'
    await attemptLogin(undefined, undefined, true)

    expect(mocks.password).toHaveBeenCalled()
    expect(mocks.beginOAuthLogin).not.toHaveBeenCalled()
    expect(mocks.setupSdk).toHaveBeenCalledWith({
      apiBaseUrl: undefined,
      apiProxy: 'http://proxy.example.test:8080',
      apiToken: 'legacy-api-token',
    })
    expect(mocks.applyLogin).toHaveBeenCalledWith(
      'legacy-api-token',
      [],
      undefined,
      'http://proxy.example.test:8080',
    )
    expect(mocks.logoutOAuth).toHaveBeenCalledWith(
      '/tmp/socket-oauth-login-test',
      { apiProxy: 'http://proxy.example.test:8080' },
    )
  })

  it.each([undefined, '', '  '])(
    'cancels an empty or dismissed API token prompt (%s)',
    async value => {
      mocks.password.mockResolvedValueOnce(value)

      await expect(attemptLogin(undefined, undefined, true)).resolves.toEqual({
        ok: false,
        message: 'Canceled',
        cause: 'Canceled by user',
      })
      expect(mocks.setupSdk).not.toHaveBeenCalled()
      expect(mocks.logger.fail).toHaveBeenCalledWith('Canceled by user')
    },
  )

  it('reports API-token setup and organization lookup failures', async () => {
    mocks.setupSdk.mockResolvedValueOnce({
      ok: false,
      message: 'Invalid API token',
      cause: 'Unauthorized',
    })

    await attemptLogin(undefined, undefined, true)
    expect(process.exitCode).toBe(1)
    expect(mocks.logger.fail).toHaveBeenCalledWith(
      'Invalid API token Unauthorized',
    )

    process.exitCode = 0
    mocks.setupSdk.mockResolvedValueOnce({ ok: true, data: { sdk: true } })
    mocks.fetchOrganization.mockResolvedValueOnce({
      ok: false,
      message: 'Organization lookup failed',
      cause: 'Unavailable',
    })
    await attemptLogin(undefined, undefined, true)
    expect(process.exitCode).toBe(1)
    expect(mocks.logger.fail).toHaveBeenCalledWith(
      'Organization lookup failed Unavailable',
    )
    expect(mocks.applyLogin).not.toHaveBeenCalled()
  })

  it('lets users choose an enforced enterprise organization or cancel', async () => {
    mocks.getEnterpriseOrgs.mockReturnValue([
      { id: 'org-a', name: 'Acme' },
      { id: 'org-b' },
    ])
    mocks.select.mockResolvedValueOnce('org-b').mockResolvedValueOnce(false)

    await attemptLogin(undefined, undefined, true)
    expect(mocks.applyLogin).toHaveBeenCalledWith(
      'legacy-api-token',
      ['org-b'],
      undefined,
      'http://proxy.example.test:8080',
    )

    vi.clearAllMocks()
    mocks.getEnterpriseOrgs.mockReturnValue([
      { id: 'org-a', name: 'Acme' },
      { id: 'org-b', name: 'Globex' },
    ])
    mocks.setupSdk.mockResolvedValue({ ok: true, data: { sdk: true } })
    mocks.fetchOrganization.mockResolvedValue({
      ok: true,
      data: { organizations: [{ slug: 'acme' }] },
    })
    mocks.password.mockResolvedValue('legacy-api-token')
    mocks.select.mockResolvedValueOnce(undefined)

    await expect(
      attemptLogin(undefined, undefined, true),
    ).resolves.toMatchObject({
      message: 'Canceled',
    })
    expect(mocks.applyLogin).not.toHaveBeenCalled()
  })

  it('handles a single enterprise organization and tab-completion outcomes', async () => {
    mocks.getEnterpriseOrgs.mockReturnValue([{ id: 'org-a', name: 'Acme' }])
    mocks.confirm.mockResolvedValueOnce(true)
    mocks.select.mockResolvedValue(true)
    mocks.setupTabCompletion.mockResolvedValueOnce({ ok: false })

    await attemptLogin(undefined, undefined, true)
    expect(mocks.select).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Would you like to install bash tab completion?',
      }),
    )
    expect(mocks.applyLogin).toHaveBeenCalledWith(
      'legacy-api-token',
      ['org-a'],
      undefined,
      'http://proxy.example.test:8080',
    )
    expect(mocks.logger.fail).toHaveBeenCalledWith(
      'Failed to install tab completion script. Try `socket install completion` later.',
    )

    vi.clearAllMocks()
    mocks.setupSdk.mockResolvedValue({ ok: true, data: { sdk: true } })
    mocks.fetchOrganization.mockResolvedValue({
      ok: true,
      data: { organizations: [{ slug: 'acme' }] },
    })
    mocks.getEnterpriseOrgs.mockReturnValue([{ id: 'org-a', name: 'Acme' }])
    mocks.password.mockResolvedValue('legacy-api-token')
    mocks.confirm.mockResolvedValueOnce(undefined)
    await expect(
      attemptLogin(undefined, undefined, true),
    ).resolves.toMatchObject({
      message: 'Canceled',
    })
    expect(mocks.applyLogin).not.toHaveBeenCalled()
  })

  it('cancels before setup when the tab-completion choice is dismissed', async () => {
    mocks.select.mockResolvedValueOnce(undefined)

    await expect(
      attemptLogin(undefined, undefined, true),
    ).resolves.toMatchObject({
      message: 'Canceled',
    })
    expect(mocks.applyLogin).not.toHaveBeenCalled()
    expect(mocks.logger.fail).toHaveBeenCalledWith('Canceled by user')
  })

  it('confirms successful tab-completion setup', async () => {
    mocks.getEnterpriseOrgs.mockReturnValue([])
    mocks.fetchOrganization.mockResolvedValue({
      ok: true,
      data: { organizations: [{ slug: 'acme' }] },
    })
    mocks.password.mockResolvedValue('api-token')
    mocks.confirm.mockResolvedValue(true)
    mocks.select.mockResolvedValue(true)
    mocks.setupTabCompletion.mockResolvedValueOnce({
      ok: true,
      data: {
        dropIn: '/tmp/bash-completion/completions/socket',
        loadCommand: "source '/tmp/bash-completion/completions/socket'",
      },
    })

    await attemptLogin(undefined, undefined, true)
    expect(mocks.select).toHaveBeenCalledTimes(1)
    expect(mocks.setupTabCompletion).toHaveBeenCalledWith('socket')
    expect(mocks.logger.log).toHaveBeenCalledWith(
      "source '/tmp/bash-completion/completions/socket'",
    )
  })

  it('does not persist API credentials when config comes from flags', async () => {
    mocks.getEnterpriseOrgs.mockReturnValue([])
    mocks.setupSdk.mockResolvedValue({ ok: true, data: { sdk: true } })
    mocks.fetchOrganization.mockResolvedValue({
      ok: true,
      data: { organizations: [{ slug: 'acme' }] },
    })
    mocks.password.mockResolvedValue('api-token')
    mocks.select.mockResolvedValue(false)
    mocks.setupTabCompletion.mockResolvedValue({ ok: true })
    mocks.isConfigFromFlag.mockReturnValue(true)
    await attemptLogin(undefined, undefined, true)
    expect(mocks.logoutOAuth).not.toHaveBeenCalled()
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('config is in read-only mode'),
    )
    mocks.isConfigFromFlag.mockReturnValue(false)
  })

  it('reports when API credentials cannot be persisted', async () => {
    mocks.config['apiToken'] = 'legacy-api-token'
    vi.clearAllMocks()
    mocks.setupSdk.mockResolvedValue({ ok: true, data: { sdk: true } })
    mocks.fetchOrganization.mockResolvedValue({
      ok: true,
      data: { organizations: [{ slug: 'acme' }] },
    })
    mocks.password.mockResolvedValue('new-api-token')
    mocks.select.mockResolvedValue(false)
    mocks.getEnterpriseOrgs.mockReturnValue([])
    mocks.applyLogin.mockImplementationOnce(() => {
      throw new Error('cannot write config')
    })
    await attemptLogin(undefined, undefined, true)
    expect(process.exitCode).toBe(1)
    expect(mocks.logger.fail).toHaveBeenCalledWith('API login failed')
  })

  it('warns when previous OAuth credentials cannot be removed', async () => {
    const constantsModule = await import('../../../../../src/constants.mts')
    const appDataPath = constantsModule.default.socketAppDataPath
    constantsModule.default.socketAppDataPath = '/tmp/socket-oauth-login-test'
    mocks.logoutOAuth.mockRejectedValueOnce(new Error('disk unavailable'))

    await attemptLogin(undefined, undefined, true)

    expect(mocks.logoutOAuth).toHaveBeenCalledWith(
      '/tmp/socket-oauth-login-test',
      { apiProxy: 'http://proxy.example.test:8080' },
    )
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      'The previous browser sign-in could not be removed.',
    )
    constantsModule.default.socketAppDataPath = appDataPath
  })

  it('reports a warning returned while removing previous OAuth credentials', async () => {
    const constantsModule = await import('../../../../../src/constants.mts')
    const appDataPath = constantsModule.default.socketAppDataPath
    constantsModule.default.socketAppDataPath = '/tmp/socket-oauth-login-test'
    mocks.logoutOAuth.mockResolvedValueOnce({ warning: 'Old session expired' })

    await attemptLogin(undefined, undefined, true)

    expect(mocks.logger.warn).toHaveBeenCalledWith('Old session expired')
    constantsModule.default.socketAppDataPath = appDataPath
  })

  it('logs the authorization URL and warns when an environment token overrides OAuth', async () => {
    const constantsModule = await import('../../../../../src/constants.mts')
    constantsModule.default.ENV.SOCKET_CLI_API_TOKEN = 'session-token'

    await attemptLogin(undefined, undefined)
    const oauthOptions = mocks.beginOAuthLogin.mock.calls[0]?.[0]
    oauthOptions.onAuthorizationUrl('https://api.socket.dev/authorize')
    expect(mocks.logger.log).toHaveBeenCalledWith('Open this link to sign in:')
    expect(mocks.logger.log).toHaveBeenCalledWith(
      'https://api.socket.dev/authorize',
    )
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('This session still uses SOCKET_CLI_API_TOKEN'),
    )
    constantsModule.default.ENV.SOCKET_CLI_API_TOKEN = ''
  })

  it('reports invalid OAuth URLs, config overrides, and saved-token cancellation', async () => {
    mocks.isConfigFromFlag.mockReturnValue(true)
    await expect(attemptLogin(undefined, undefined)).rejects.toThrow(
      'Browser sign-in cannot be saved',
    )

    mocks.isConfigFromFlag.mockReturnValue(false)
    await expect(attemptLogin('not a URL', undefined)).rejects.toThrow(
      'configured Socket API URL is invalid for OAuth',
    )

    mocks.config['apiToken'] = 'existing-api-token'
    mocks.select.mockResolvedValueOnce(undefined)
    await expect(attemptLogin(undefined, undefined)).resolves.toMatchObject({
      message: 'Canceled',
    })
    expect(mocks.beginOAuthLogin).not.toHaveBeenCalled()
  })

  it('reports OAuth SDK and organization validation failures without replacing credentials', async () => {
    mocks.config['apiToken'] = 'existing-api-token'
    mocks.select.mockResolvedValueOnce('oauth')
    mocks.getEnterpriseOrgs.mockReturnValue([])
    mocks.setupSdk.mockResolvedValueOnce({
      ok: false,
      message: 'OAuth token rejected',
      cause: 'Unauthorized',
    })
    await attemptLogin(undefined, undefined)
    expect(process.exitCode).toBe(1)
    expect(mocks.saveOAuthCredentials).not.toHaveBeenCalled()
    expect(mocks.config['apiToken']).toBe('existing-api-token')

    process.exitCode = 0
    mocks.select.mockResolvedValueOnce('oauth')
    mocks.getEnterpriseOrgs.mockReturnValue([])
    mocks.setupSdk.mockResolvedValueOnce({ ok: true, data: { sdk: true } })
    mocks.fetchOrganization.mockResolvedValueOnce({
      ok: false,
      message: 'Organization lookup failed',
      cause: 'Unavailable',
    })
    await attemptLogin(undefined, undefined)
    expect(process.exitCode).toBe(1)
    expect(mocks.saveOAuthCredentials).not.toHaveBeenCalled()
    expect(mocks.config['apiToken']).toBe('existing-api-token')

    mocks.select.mockResolvedValueOnce('oauth')
    mocks.getEnterpriseOrgs.mockReturnValue([])
    mocks.setupSdk.mockResolvedValueOnce({ ok: true, data: { sdk: true } })
    mocks.fetchOrganization.mockResolvedValueOnce({
      ok: true,
      data: { organizations: [] },
    })
    process.exitCode = 0
    await attemptLogin(undefined, undefined)
    expect(mocks.saveOAuthCredentials).not.toHaveBeenCalled()
    expect(mocks.config['apiToken']).toBe('existing-api-token')
    expect(mocks.logger.fail).toHaveBeenCalledWith(
      expect.stringContaining('no accessible organization'),
    )
  })
})
