import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { writeCdxgenFixture } from '../../../../../scripts/sea/build/cdxgen-fixture.mts'

const worker = vi.hoisted(() => ({
  socketIpc: undefined as unknown,
}))

vi.mock(import('node:worker_threads'), async original => ({
  ...(await original()),
  workerData: worker,
}))

let root: string
let originalExitCode: typeof process.exitCode
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'socket-cdxgen-api-'))
  originalExitCode = process.exitCode
  process.exitCode = 0
  vi.resetModules()
})

afterEach(async () => {
  process.exitCode = originalExitCode
  worker.socketIpc = undefined
  vi.restoreAllMocks()
  await rm(root, { force: true, recursive: true })
})

it('routes a valid worker request to the Yarn lockfile converter', async () => {
  const projectPath = path.join(root, 'project')
  const outputPath = path.join(root, 'package-lock.json')
  await writeCdxgenFixture(projectPath, 'yarn')
  worker.socketIpc = { outputPath, projectPath }
  await import('../../../../../src/sea/adapters/synp-worker.mts')
  await vi.waitFor(async () => {
    const lock = JSON.parse(await readFile(outputPath, 'utf8'))
    expect(lock).toMatchObject({
      lockfileVersion: 1,
      dependencies: { 'is-number': { version: '7.0.0' } },
    })
  })
  expect(process.exitCode).toBe(0)
})

it('rejects an output path other than the staged package lock', async () => {
  const outputPath = path.join(root, 'unrelated.json')
  worker.socketIpc = { outputPath, projectPath: root }
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  await import('../../../../../src/sea/adapters/synp-worker.mts')
  await vi.waitFor(() => expect(process.exitCode).toBe(1))
  expect(stderr).toHaveBeenCalledWith(
    expect.stringContaining('Invalid Socket Synp Worker request'),
  )
  await expect(readFile(outputPath)).rejects.toHaveProperty('code', 'ENOENT')
})
