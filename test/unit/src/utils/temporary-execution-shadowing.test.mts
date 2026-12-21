import { beforeEach, describe, expect, it, vi } from 'vitest'

const runtimeEnv = vi.hoisted(() => ({
  npm_config_cache: undefined as string | undefined,
  npm_config_user_agent: undefined as string | undefined,
}))

vi.mock('../../../../src/constants.mts', () => ({
  default: { ENV: runtimeEnv },
}))
vi.mock('../../../../src/utils/path.mts', () => ({
  normalizePath: (value: string) => value.replaceAll('\\', '/'),
}))

import {
  isRunningInTemporaryExecutor,
  shouldSkipShadow,
} from '../../../../src/utils/dlx-detection.mts'

describe('temporary package execution shadowing', () => {
  beforeEach(() => {
    runtimeEnv.npm_config_cache = undefined
    runtimeEnv.npm_config_user_agent = undefined
  })

  it('detects npm exec from the package manager user agent', () => {
    runtimeEnv.npm_config_user_agent = 'npm/10.0.0 node/v20.0.0 exec'

    expect(isRunningInTemporaryExecutor()).toBe(true)
    expect(shouldSkipShadow('', { cwd: '/repo' })).toBe(true)
  })

  it('detects execution from inside the configured npm cache', () => {
    runtimeEnv.npm_config_cache = `${process.cwd()}/src`

    expect(isRunningInTemporaryExecutor()).toBe(true)
    expect(
      shouldSkipShadow('', { cwd: `${runtimeEnv.npm_config_cache}/tool` }),
    ).toBe(true)
    expect(shouldSkipShadow('', { cwd: '/repo/project' })).toBe(false)
  })

  it('detects pnpm dlx and Yarn virtual-package working directories', () => {
    runtimeEnv.npm_config_user_agent = 'pnpm/9.0.0 dlx'
    expect(isRunningInTemporaryExecutor()).toBe(true)

    runtimeEnv.npm_config_user_agent = undefined
    expect(shouldSkipShadow('', { cwd: '/repo/.yarn/$$virtual/app' })).toBe(
      true,
    )
  })

  it('skips an existing Windows executable shadow without relying on package-manager state', () => {
    expect(
      shouldSkipShadow('C:\\tools\\npm.cmd', { cwd: '/repo', win32: true }),
    ).toBe(true)
    expect(shouldSkipShadow('', { cwd: '/repo', win32: true })).toBe(false)
  })

  it('allows persistent shadows from ordinary project directories', () => {
    expect(isRunningInTemporaryExecutor()).toBe(false)
    expect(shouldSkipShadow('', { cwd: '/repo/project' })).toBe(false)
  })
})
