import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { outputScanView } from '../../../../../src/commands/scan/output-scan-view.mts'
import { logger } from '../../../../../src/utils/logger.mts'

import type { SocketArtifact } from '../../../../../src/utils/alert/artifact.mts'

const artifacts: SocketArtifact[] = [
  {
    type: 'npm',
    name: 'fixture-a',
    version: '1.0.0',
    author: ['First', 'Second'],
    score: {},
  },
  {
    type: 'npm',
    name: 'fixture-b',
    version: '2.0.0',
    author: ['Only'],
    score: {},
  },
  {
    type: 'npm',
    name: 'fixture-c',
    version: '3.0.0',
    author: 'Author',
    score: {},
  },
]
const result = { ok: true as const, data: artifacts }
let cwd: string
let originalExitCode: typeof process.exitCode

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'scan-view-output-'))
  originalExitCode = process.exitCode
  process.exitCode = 0
  for (const method of ['error', 'fail', 'info', 'log'] as const) {
    vi.spyOn(logger, method).mockReturnValue(logger)
  }
})

afterEach(async () => {
  process.exitCode = originalExitCode
  vi.restoreAllMocks()
  await rm(cwd, { force: true, recursive: true })
})

it('prints artifact JSON to stdout', async () => {
  await outputScanView(result, 'fixture', 'scan-id', '-', 'json')
  expect(JSON.parse(vi.mocked(logger.log).mock.lastCall![0])).toEqual(result)
})

it('writes JSON when text output names a .json file', async () => {
  const filename = path.join(cwd, 'scan.json')
  await outputScanView(result, 'fixture', 'scan-id', filename, 'text')
  expect(JSON.parse(await readFile(filename, 'utf8'))).toEqual(result)
  expect(logger.log).not.toHaveBeenCalled()
})

it('formats all three author forms and saves the dashboard link in Markdown', async () => {
  const filename = path.join(cwd, 'scan.md')
  await outputScanView(result, 'fixture', 'scan-id', filename, 'markdown')
  const output = await readFile(filename, 'utf8')
  for (const text of [
    '# Scan Details',
    'fixture-a',
    'First et.al.',
    'Only',
    'Author',
    '/dashboard/org/fixture/sbom/scan-id',
  ]) {
    expect(output).toContain(text)
  }
  expect(output).not.toContain('Second')
  await outputScanView(result, 'fixture', 'scan-id', '-', 'markdown')
  expect(logger.log).toHaveBeenLastCalledWith(output)
})

it.each([
  ['json', 'scan', 'JSON'],
  ['text', 'scan.json', 'JSON'],
  ['markdown', 'scan', 'Markdown'],
] as const)(
  'reports a %s write failure through the CLI exit code',
  async (output, filename, format) => {
    await outputScanView(
      result,
      'fixture',
      'scan-id',
      path.join(cwd, 'missing', filename),
      output,
    )
    expect(process.exitCode).toBe(1)
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'ENOENT' }),
    )
    expect(logger.fail).toHaveBeenCalledWith(
      expect.stringContaining(`${format} file`),
    )
    if (format === 'JSON') {
      expect(JSON.parse(vi.mocked(logger.log).mock.lastCall![0])).toMatchObject(
        {
          ok: false,
          message: 'File Write Failure',
        },
      )
    } else {
      expect(logger.log).not.toHaveBeenCalled()
    }
  },
)

it.each([
  ['json', 3, 3],
  ['text', 3, 3],
  ['json', 0, 1],
  ['text', undefined, 1],
] as const)(
  'reports a failed scan in %s output with result code %s',
  async (output, code, expected) => {
    const failure = { ok: false as const, code, message: 'Scan unavailable' }
    await outputScanView(failure, 'fixture', 'scan-id', '-', output)
    expect(process.exitCode).toBe(expected)
    if (output === 'json') {
      expect(JSON.parse(vi.mocked(logger.log).mock.lastCall![0])).toEqual(
        failure,
      )
    } else {
      expect(logger.fail).toHaveBeenCalledWith(
        expect.stringContaining(failure.message),
      )
    }
  },
)
