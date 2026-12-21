import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { cmdScanReachSarif } from '../../../../../src/commands/scan/cmd-scan-reach-sarif.mts'
import { logger } from '../../../../../src/utils/logger.mts'

function run(...argv: string[]) {
  return cmdScanReachSarif.run(argv, import.meta, {
    parentName: 'socket scan',
  })
}

describe('socket scan reach-sarif', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'facts-sarif-'))
  })
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('writes an offline report without overwriting its source or earlier output', async () => {
    const facts = path.join(dir, 'facts.json')
    const dest = path.join(dir, 'reports', 'out.sarif')
    const data = '{"components":[]}'
    await fs.writeFile(facts, data)
    await run(facts, '--file', dest)
    expect(JSON.parse(await fs.readFile(dest, 'utf8'))).toMatchObject({
      version: '2.1.0',
      runs: [{ results: [] }],
    })
    await expect(run(facts, '--file', facts)).rejects.toThrow()
    expect(await fs.readFile(facts, 'utf8')).toBe(data)
  })
  it('propagates unexpected SARIF generation failures to the caller', async () => {
    const failure = new Error('report generator unavailable')
    const facts = path.join(dir, 'facts.json')
    await fs.writeFile(facts, '{"components":[]}')
    const sarif = await import(
      '../../../../../src/commands/scan/reach-sarif.mts'
    )
    const generate = vi
      .spyOn(sarif, 'createReachabilitySarif')
      .mockImplementationOnce(() => {
        throw failure
      })
    try {
      await expect(run(facts)).rejects.toBe(failure)
    } finally {
      generate.mockRestore()
    }
  })

  it('prints a valid SARIF document to standard output for --file=-', async () => {
    const facts = path.join(dir, 'facts.json')
    await fs.writeFile(facts, '{"components":[]}')
    const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
    try {
      await run(facts, '--file=-')
      expect(log).toHaveBeenCalledOnce()
      expect(JSON.parse(String(log.mock.lastCall?.[0]))).toMatchObject({
        version: '2.1.0',
        runs: [{ results: [] }],
      })
    } finally {
      log.mockRestore()
    }
  })

  it.each([
    [['one.json', 'two.json'], 'at most one'],
    [['--sarif-grouping', 'package'], '--sarif-grouping must be'],
    [['--sarif-reachability', 'possible'], '--sarif-reachability must be'],
  ] as const)(
    'validates report options before opening a file',
    async (args, message) => {
      await expect(run(...args)).rejects.toThrow(message)
    },
  )

  it('accepts a dry run before reading a missing facts file', async () => {
    await expect(
      run(path.join(dir, 'missing.json'), '--dry-run'),
    ).resolves.toBeUndefined()
  })

  it('includes the facts path when a read error has no message', async () => {
    const facts = path.join(dir, 'facts.json')
    const read = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(new Error())
    try {
      await expect(run(facts)).rejects.toThrow(
        `Could not read reachability facts from ${facts}. Check that the file can be read. Unknown error`,
      )
    } finally {
      read.mockRestore()
    }
  })
  it('asks for a file path when the input is a folder', async () => {
    await expect(run(dir)).rejects.toThrow(
      'This path is a folder. Give the path to the facts file.',
    )
  })

  it('reports a missing or malformed input without creating an output', async () => {
    const facts = path.join(dir, 'missing.json')
    const dest = path.join(dir, 'out.sarif')
    await expect(run(facts, '--file', dest)).rejects.toThrow(
      'Check the file path',
    )
    await fs.writeFile(facts, 'private input text')
    await expect(run(facts, '--file', dest)).rejects.toThrow(
      `Invalid JSON in reachability facts file ${facts}. Run \`socket scan reach\``,
    )
    await expect(run(facts)).rejects.not.toThrow('private input text')
    await fs.writeFile(facts, '{"components":false}')
    await expect(run(facts, '--file', dest)).rejects.toThrow(
      `Could not use ${facts}. Invalid reachability facts at components`,
    )
    await expect(fs.stat(dest)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
