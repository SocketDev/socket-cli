import { afterEach, describe, expect, it, vi } from 'vitest'

import { NPM } from '../../../src/constants.mts'
import { shadowNpmInstall } from '../../../src/shadow/npm/install.mts'
import { isNpmFundFlag, runAgentInstall } from '../../../src/utils/agent.mts'
import { spawn } from '../../../src/utils/spawn.mts'

import type { EnvDetails } from '../../../src/utils/package-environment.mts'

vi.mock('../../../src/shadow/npm/install.mts', () => ({
  shadowNpmInstall: vi.fn(() => 'shadow-result'),
}))

vi.mock('../../../src/utils/spawn.mts', () => ({
  spawn: vi.fn(() => 'spawn-result'),
}))

describe('runAgentInstall', () => {
  afterEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  const npmDetails = {
    agent: NPM,
    agentExecPath: '/usr/bin/npm',
    agentVersion: { major: 10, minor: 0, patch: 0 },
    pkgPath: '/tmp/package',
  } as EnvDetails

  it('uses the npm shadow installer outside standalone SEA', () => {
    vi.stubEnv('SOCKET_SEA_BUILD', undefined)

    expect(runAgentInstall(npmDetails, { args: ['--ignore-scripts'] })).toBe(
      'shadow-result',
    )
    expect(shadowNpmInstall).toHaveBeenCalledWith({
      agentExecPath: '/usr/bin/npm',
      cwd: '/tmp/package',
      args: ['--ignore-scripts'],
      spinner: undefined,
    })
  })

  it.each(['npm', 'pnpm', 'yarn'])(
    'runs native %s installs through Socket Firewall',
    agent => {
      vi.stubEnv('SOCKET_SEA_BUILD', 'true')
      const agentExecPath = '/tools/' + agent

      expect(
        runAgentInstall({ ...npmDetails, agent, agentExecPath } as EnvDetails),
      ).toBe('spawn-result')
      expect(spawn).toHaveBeenCalledWith(
        'sfw',
        expect.arrayContaining([agentExecPath, 'install']),
        expect.objectContaining({ cwd: npmDetails.pkgPath }),
      )
      expect(shadowNpmInstall).not.toHaveBeenCalled()
    },
  )
})

it('recognizes only the explicit npm funding switches', () => {
  expect(isNpmFundFlag('--fund')).toBe(true)
  expect(isNpmFundFlag('--no-fund')).toBe(true)
  expect(isNpmFundFlag('--funding')).toBe(false)
})
