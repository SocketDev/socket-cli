import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished } from 'vitest'

import {
  extractOverridesFromPnpmLockSrc,
  extractPurlsFromPnpmLockfile,
  parsePnpmLockfile,
  parsePnpmLockfileVersion,
  readPnpmLockfile,
} from '../../../../src/utils/pnpm.mts'

it('preserves override indentation and CRLF without copying importer settings', () => {
  const overrides = 'overrides:\r\n  first: 2\r\n  second: 3\r\n'
  expect(extractOverridesFromPnpmLockSrc(overrides + 'importers: {}')).toBe(
    overrides,
  )
  expect(extractOverridesFromPnpmLockSrc('importers: {}')).toBe('')
})

it('reads lockfile versions from disk and omits missing package references', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-pnpm-lock-'))
  onTestFinished(() => fs.rm(dir, { force: true, recursive: true }))
  const file = path.join(dir, 'pnpm-lock.yaml')
  expect(await readPnpmLockfile(file)).toBeUndefined()
  await fs.writeFile(
    file,
    "lockfileVersion: '6.0'\npackages:\n  /widget@1.2.3:\n    optionalDependencies:\n      missing: 2.0.0\n",
  )
  const lock = parsePnpmLockfile(await readPnpmLockfile(file))!
  expect(parsePnpmLockfileVersion(lock.lockfileVersion)?.major).toBe(6)
  expect(parsePnpmLockfileVersion('invalid')).toBeUndefined()
  expect(await extractPurlsFromPnpmLockfile(lock)).toEqual([
    'pkg:npm/widget@1.2.3',
  ])
})

it('returns no lockfile version when given an invalidated value', () => {
  const { proxy, revoke } = Proxy.revocable({}, {})
  revoke()
  expect(parsePnpmLockfileVersion(proxy)).toBeUndefined()
})
