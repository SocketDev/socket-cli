import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import which from 'which'

import { isSeaBuild } from '../../../../../src/build-target.mts'
import {
  cmdSfw,
  cmdWrapper,
} from '../../../../../src/commands/wrapper/cmd-wrapper.mts'
import { postinstallWrapper } from '../../../../../src/commands/wrapper/postinstall-wrapper.mts'
import { logger } from '../../../../../src/utils/logger.mts'

const profiles = vi.hoisted(() => ({ bash: '', zsh: '' }))
vi.mock(import('../../../../../src/constants.mts'), async original => {
  const actual = await original()
  return {
    ...actual,
    default: new Proxy(actual.default, {
      get(target, key, receiver) {
        if (key === 'bashRcPath') {
          return profiles.bash
        }
        if (key === 'zshRcPath') {
          return profiles.zsh
        }
        return Reflect.get(target, key, receiver)
      },
    }),
  }
})
vi.mock('../../../../../src/build-target.mts', () => ({ isSeaBuild: vi.fn() }))
vi.mock('../../../../../src/commands/wrapper/postinstall-wrapper.mts', () => ({
  postinstallWrapper: vi.fn(),
}))

let cwd: string
let originalExitCode: typeof process.exitCode
const context = { parentName: 'socket' }
const existing = 'alias testlocal="npm test"\n'

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'socket-wrapper-options-'))
  profiles.bash = path.join(cwd, '.bashrc')
  profiles.zsh = path.join(cwd, '.zshrc')
  originalExitCode = process.exitCode
  process.exitCode = 0
  vi.resetAllMocks()
  for (const method of ['fail', 'log', 'success'] as const) {
    vi.spyOn(logger, method).mockReturnValue(logger)
  }
})

afterEach(async () => {
  process.exitCode = originalExitCode
  vi.restoreAllMocks()
  await rm(cwd, { force: true, recursive: true })
})

it('runs the install hook without editing shell aliases through the command handler', async () => {
  await cmdWrapper.run(['--postinstall'], import.meta, context)
  expect(postinstallWrapper).toHaveBeenCalledOnce()
  await expect(readFile(profiles.bash)).rejects.toHaveProperty('code', 'ENOENT')
})

it('adds native aliases to both profiles and leaves unrelated aliases after disabling', async () => {
  vi.mocked(isSeaBuild).mockReturnValue(true)
  const lookup = vi.spyOn(which, 'sync').mockReturnValue(null)
  await Promise.all([
    writeFile(profiles.bash, existing),
    writeFile(profiles.zsh, existing),
  ])

  await cmdSfw.run(['enable'], import.meta, context)
  const enabledProfiles = await Promise.all([
    readFile(profiles.bash, 'utf8'),
    readFile(profiles.zsh, 'utf8'),
  ])
  for (const contents of enabledProfiles) {
    expect(contents).toContain('alias npm="socket npm --"')
    expect(contents).toContain('alias npx="socket npx --"')
  }
  expect(lookup).not.toHaveBeenCalled()

  await cmdWrapper.run(['disable'], import.meta, context)
  expect(await readFile(profiles.bash, 'utf8')).toBe(existing)
  expect(await readFile(profiles.zsh, 'utf8')).toBe(existing)
})

it('declines to edit a profile when the external firewall is missing', async () => {
  await writeFile(profiles.bash, existing)
  vi.spyOn(which, 'sync').mockReturnValue(null)
  await cmdWrapper.run(['on'], import.meta, context)
  expect(process.exitCode).toBe(1)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('sfw on your PATH'),
  )
  expect(await readFile(profiles.bash, 'utf8')).toBe(existing)
})

it('reports missing profiles instead of creating them', async () => {
  vi.mocked(isSeaBuild).mockReturnValue(true)
  await cmdSfw.run(['on'], import.meta, context)
  expect(process.exitCode).toBe(1)
  expect(logger.fail).toHaveBeenCalledWith(
    expect.stringContaining('No Bash or Zsh profile found'),
  )
  await expect(readFile(profiles.zsh)).rejects.toHaveProperty('code', 'ENOENT')
})

it('validates modes and leaves shell profiles unchanged on a dry run', async () => {
  await writeFile(profiles.bash, existing)
  await cmdWrapper.run(['off', 'on'], import.meta, context)
  expect(process.exitCode).toBe(2)
  await cmdWrapper.run(['on', '--dry-run'], import.meta, context)
  expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('DryRun'))
  expect(await readFile(profiles.bash, 'utf8')).toBe(existing)
})
