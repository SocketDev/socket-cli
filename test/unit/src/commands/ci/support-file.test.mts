import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vitest'

import { parseCiReportFlags } from '../../../../../src/commands/ci/report-files.mts'
import { withSupportFile } from '../../../../../src/commands/ci/support-file.mts'
import constants from '../../../../../src/constants.mts'
import {
  setCiExitCode,
  setCiExitCodePolicy,
} from '../../../../../src/utils/ci-exit-code.mts'
import { spawnSocketCli } from '../../../../utils.mts'

const scanId = '11111111-1111-4111-8111-111111111111'
const previous = process.exitCode
let dir: string
let file: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'socket-support-'))
  file = path.join(dir, 'support.json')
  setCiExitCodePolicy({ disableBlocking: false })
  process.exitCode = 0
})

afterEach(async () => {
  setCiExitCodePolicy()
  process.exitCode = previous
  await rm(dir, { recursive: true, force: true })
})

it('records a block even when CI allows it', async () => {
  setCiExitCodePolicy({ disableBlocking: true })
  const support = { path: file, scanId }
  await withSupportFile(support, async () => {
    setCiExitCode('blocking')
  })
  expect(process.exitCode).toBe(0)
  expect(JSON.parse(await readFile(file, 'utf8'))).toStrictEqual({
    cliVersion: constants.ENV.INLINED_SOCKET_CLI_VERSION,
    scanId,
    result: 'blocking',
  })
  if (process.platform !== 'win32') {
    expect((await stat(file)).mode & 0o077).toBe(0)
  }
})

it('keeps paths, raw errors and malformed IDs out of the file', async () => {
  const error = new Error('Bearer secret')
  await expect(
    withSupportFile({ path: file, scanId: 'private/key' }, async () => {
      throw error
    }),
  ).rejects.toBe(error)
  expect(JSON.parse(await readFile(file, 'utf8'))).toStrictEqual({
    cliVersion: constants.ENV.INLINED_SOCKET_CLI_VERSION,
    scanId: null,
    result: 'infrastructure',
  })
})

it('keeps an existing file and the original API exit code', async () => {
  await writeFile(file, 'old')
  setCiExitCodePolicy({ disableBlocking: false, exitCodeOnApiError: 17 })
  await withSupportFile({ path: file }, async () => {
    setCiExitCode('api')
  })
  expect(process.exitCode).toBe(17)
  expect(await readFile(file, 'utf8')).toBe('old')
})

it('does not require a diff or reuse another report path', () => {
  expect(parseCiReportFlags({ supportFile: file })).toMatchObject({
    needsDiff: false,
    requiresComparison: false,
    support: { path: file },
  })
  expect(() => parseCiReportFlags({ supportFile: ' ' })).toThrow(
    '--support-file',
  )
  expect(() =>
    parseCiReportFlags({ supportFile: file, jsonFile: file }),
  ).toThrow('different path')
})

it.each([
  ['--baseline-strategy', 'private-name'],
  ['--legal-format', 'private-name'],
  ['--reach', '--reach-advisories', 'private-name'],
])('records usage without leaking the value of %s', async (...args) => {
  const result = await spawnSocketCli(
    constants.binCliPath,
    ['ci', '--support-file', file, ...args],
    { env: { GITHUB_EVENT_NAME: 'push' } },
  )
  expect(result.code).toBe(2)
  const text = await readFile(file, 'utf8')
  expect(text).not.toContain('private-name')
  expect(JSON.parse(text)).toStrictEqual({
    cliVersion: expect.stringMatching(/^\d+\./u),
    result: 'usage',
    scanId: null,
  })
})

it.each([
  ['push', '--dry-run'],
  ['issue_comment', '--disable-ignore'],
])('skips the file for %s with %s', async (event, flag) => {
  const result = await spawnSocketCli(
    constants.binCliPath,
    ['ci', '--support-file', file, flag],
    { env: { GITHUB_EVENT_NAME: event } },
  )
  expect(result.code).toBe(0)
  await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
})
