import { describe, expect, it, vi } from 'vitest'

import { attemptLogin } from '../../../../../src/commands/login/attempt-login.mts'
import { cmdLogin } from '../../../../../src/commands/login/cmd-login.mts'
import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

vi.mock('@socketregistry/is-interactive/index.cjs', () => ({
  default: () => true,
}))
vi.mock(
  import('../../../../../src/utils/terminal/session.mts'),
  async original => ({
    ...(await original()),
    nonInteractive: false,
  }),
)
vi.mock('../../../../../src/commands/login/attempt-login.mts', () => ({
  attemptLogin: vi.fn(),
}))

describe('socket login', async () => {
  const { binCliPath } = constants

  cmdit(
    ['login', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Sign in to Socket and configure the CLI

          Usage
            $ socket login [options]

          API Token Requirements
            - Quota: 1 unit

          By default, opens a browser for read-only package, alert, and threat-feed
          access. Use --api-token for scans and write operations. A sign-in URL is
          printed so you can open it manually if the browser does not launch.

          Options
            --api-base-url      API server for API-token login
            --api-proxy         Proxy to use when making connection to API server
            --api-token         Use masked API-token login for scans and write commands

          Examples
            $ socket login
            $ socket login --api-token
            $ socket login --api-proxy=http://localhost:1234"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket login\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain('`socket login`')
    },
  )

  cmdit(
    [
      'login',
      'mootools',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket login\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})

it.each([
  [[], ['', '', false]],
  [
    [
      '--api-token',
      '--api-base-url=https://api.example.test',
      '--api-proxy=http://proxy.example.test:8080',
    ],
    ['https://api.example.test', 'http://proxy.example.test:8080', true],
  ],
] as const)('forwards interactive login options %j', async (args, expected) => {
  vi.mocked(attemptLogin).mockClear()
  await cmdLogin.run(args, import.meta, { parentName: 'socket' })

  expect(attemptLogin).toHaveBeenCalledExactlyOnceWith(...expected)
})
