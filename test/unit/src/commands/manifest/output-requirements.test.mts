import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { outputRequirements } from '../../../../../src/commands/manifest/output-requirements.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { serializeResultJson } from '../../../../../src/utils/serialize-result-json.mts'

vi.mock('../../../../../src/utils/logger.mts', () => ({
  logger: { fail: vi.fn(), log: vi.fn() },
}))
vi.mock('../../../../../src/utils/serialize-result-json.mts', () => ({
  serializeResultJson: vi.fn(() => '{"ok":true}\n'),
}))
vi.mock('../../../../../src/utils/fail-msg-with-badge.mts', () => ({
  failMsgWithBadge: vi.fn((message: string) => `failed: ${message}`),
}))

describe('outputting converted Conda requirements', () => {
  const originalExitCode = process.exitCode
  let directory: string

  afterEach(() => {
    process.exitCode = originalExitCode
    if (directory) {
      fs.rmSync(directory, { recursive: true, force: true })
    }
    vi.clearAllMocks()
  })

  function filePath() {
    directory ??= fs.mkdtempSync(path.join(os.tmpdir(), 'requirements-output-'))
    return path.join(directory, 'requirements.txt')
  }

  function resetDirectory() {
    if (directory) {
      fs.rmSync(directory, { recursive: true, force: true })
    }
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'requirements-output-'))
  }

  it('logs JSON to stdout or writes it to the selected file', async () => {
    const result = { ok: true, data: { content: 'source', pip: 'requests' } }

    await outputRequirements(result, 'json', '-')
    expect(logger.log).toHaveBeenCalledWith('{"ok":true}\n')

    const output = filePath()
    await outputRequirements(result, 'json', output)
    expect(fs.readFileSync(output, 'utf8')).toBe('{"ok":true}\n')
    expect(serializeResultJson).toHaveBeenCalledWith(result)
  })

  it('formats Markdown and plain text for stdout and files', async () => {
    resetDirectory()
    const result = { ok: true, data: { content: 'source', pip: 'requests' } }
    await outputRequirements(result, 'markdown', '-')
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('```file=requirements.txt\nrequests\n```'),
    )

    await outputRequirements(result, 'markdown', filePath())
    expect(fs.readFileSync(filePath(), 'utf8')).toContain(
      '# Converted Conda file',
    )

    await outputRequirements(result, 'text', '-')
    expect(logger.log).toHaveBeenCalledWith('requests')
    expect(logger.log).toHaveBeenCalledWith('')

    await outputRequirements(result, 'text', filePath())
    expect(fs.readFileSync(filePath(), 'utf8')).toBe('requests')
  })

  it.each([true, false])(
    'refuses a symbolic link when its target exists: %s',
    async exists => {
      resetDirectory()
      const output = filePath()
      const target = path.join(directory, 'target.txt')
      if (exists) {
        fs.writeFileSync(target, 'original')
      }
      fs.symlinkSync(target, output, 'file')
      await expect(
        outputRequirements(
          { ok: true, data: { content: '', pip: 'demo' } },
          'text',
          output,
        ),
      ).rejects.toThrow('Expected a regular output file')
      expect(fs.lstatSync(output).isSymbolicLink()).toBe(true)
      if (exists) {
        expect(fs.readFileSync(target, 'utf8')).toBe('original')
      } else {
        expect(fs.existsSync(target)).toBe(false)
      }
    },
  )

  it('sets failure status and emits JSON or a user-facing error', async () => {
    const result = {
      ok: false,
      message: 'conversion failed',
      cause: 'missing pip block',
      code: 7,
    } as const

    await outputRequirements(result, 'json', '-')
    expect(process.exitCode).toBe(7)
    expect(logger.log).toHaveBeenCalledWith('{"ok":true}\n')

    process.exitCode = undefined
    await outputRequirements({ ...result, code: undefined }, 'text', '-')
    expect(process.exitCode).toBe(1)
    expect(logger.fail).toHaveBeenCalledWith('failed: conversion failed')
  })
})

it('refuses to replace a requirements file with another hard link when writing in place', async ({
  onTestFinished,
}) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'requirements-hard-link-'))
  onTestFinished(() => fs.rmSync(temp, { recursive: true, force: true }))
  const original = path.join(temp, 'original.txt')
  const output = path.join(temp, 'requirements.txt')
  fs.writeFileSync(original, 'preserve this content')
  fs.linkSync(original, output)

  await expect(
    outputRequirements(
      { ok: true, data: { content: '', pip: 'example' } },
      'text',
      output,
      true,
    ),
  ).rejects.toThrow('Output file changed while opening')
  expect(fs.readFileSync(original, 'utf8')).toBe('preserve this content')
  expect(fs.readFileSync(output, 'utf8')).toBe('preserve this content')
})
