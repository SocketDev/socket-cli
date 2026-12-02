import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { generateSocketFactsForFix } from './generated-socket-facts.mts'
import { makeDynamicSbomInference } from '../../../test/reachability-options.mts'

const mockRunDynamicSbomInference = vi.hoisted(() => vi.fn())

vi.mock('../scan/run-dynamic-sbom-inference.mts', () => ({
  runDynamicSbomInference: mockRunDynamicSbomInference,
}))

describe('generateSocketFactsForFix', () => {
  let cwd: string
  let tmpDir: string
  let existing: string
  let fresh: string

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-fix-facts-cwd-'))
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-fix-facts-tmp-'))
    existing = path.join(cwd, 'pom.xml.socket.facts.json')
    fresh = path.join(cwd, 'sub', 'gradle.socket.facts.json')
    await fs.mkdir(path.dirname(fresh))
    await fs.writeFile(existing, 'original')
  })

  afterEach(async () => {
    await fs.rm(cwd, { force: true, recursive: true })
    await fs.rm(tmpDir, { force: true, recursive: true })
  })

  function generateOrNone() {
    return generateSocketFactsForFix({
      context: { coanaVersion: '1.2.3', orgSlug: 'acme' },
      cwd,
      excludePaths: [],
      findFactsPaths: async () => [existing, fresh].filter(p => existsSync(p)),
      ...makeDynamicSbomInference({ purlTypes: ['maven'] }),
      tmpDir,
    })
  }

  async function generate() {
    const generated = await generateOrNone()
    if (!generated) {
      throw new Error('Expected generated facts.')
    }
    return generated
  }

  it('restores the generated facts per attempt and the original facts afterwards', async () => {
    mockRunDynamicSbomInference.mockImplementation(async () => {
      await fs.writeFile(existing, 'regenerated')
      await fs.writeFile(fresh, 'generated')
      return {
        discardedFactsPaths: [],
        factsOnlyTypes: ['maven'],
        factsPaths: [existing, fresh],
      }
    })

    const generated = await generate()
    await fs.rm(existing)
    await fs.rm(fresh)
    await generated.restore()

    expect(await fs.readFile(existing, 'utf8')).toBe('regenerated')
    expect(await fs.readFile(fresh, 'utf8')).toBe('generated')

    await generated.remove()

    expect(await fs.readFile(existing, 'utf8')).toBe('original')
    expect(existsSync(fresh)).toBe(false)
  })

  it('keeps what Coana kept of each build root outside the repository', async () => {
    const entry = { factsFile: fresh, stateDir: path.join(tmpDir, 'work', 'x') }
    let workDirExisted = false
    mockRunDynamicSbomInference.mockImplementation(async ({ context }) => {
      workDirExisted = existsSync(context.workDir.dir)
      await fs.writeFile(fresh, 'generated')
      context.workDir.entries.set(entry.factsFile, entry)
      return {
        discardedFactsPaths: [],
        factsOnlyTypes: ['maven', 'nuget'],
        factsPaths: [fresh],
      }
    })

    const { factsOnlyTypes, sidecarFile } = await generate()

    expect(workDirExisted).toBe(true)
    expect(mockRunDynamicSbomInference).toHaveBeenCalledWith(
      expect.objectContaining({
        context: {
          coanaVersion: '1.2.3',
          orgSlug: 'acme',
          workDir: {
            dir: path.join(tmpDir, 'work'),
            entries: new Map([[entry.factsFile, entry]]),
            purpose: 'fix',
          },
        },
        ...makeDynamicSbomInference({ purlTypes: ['maven'] }),
      }),
    )
    expect(factsOnlyTypes).toEqual(['maven', 'nuget'])
    expect(path.dirname(sidecarFile)).toBe(tmpDir)
    expect(JSON.parse(await fs.readFile(sidecarFile, 'utf8'))).toEqual([entry])
  })

  it('writes an empty sidecar when no build root generated facts', async () => {
    mockRunDynamicSbomInference.mockResolvedValue({
      discardedFactsPaths: [],
      factsOnlyTypes: ['maven'],
      factsPaths: [],
    })

    const { factsOnlyTypes, sidecarFile } = await generate()

    expect(factsOnlyTypes).toEqual(['maven'])
    expect(JSON.parse(await fs.readFile(sidecarFile, 'utf8'))).toEqual([])
  })

  it('generates nothing when no build root was discovered', async () => {
    mockRunDynamicSbomInference.mockResolvedValue({
      discardedFactsPaths: [],
      factsOnlyTypes: undefined,
      factsPaths: [],
    })

    expect(await generateOrNone()).toBeUndefined()
    expect(await fs.readFile(existing, 'utf8')).toBe('original')
  })

  it('restores an existing facts file that generation does not rewrite', async () => {
    mockRunDynamicSbomInference.mockImplementation(async () => {
      await fs.writeFile(fresh, 'generated')
      return {
        discardedFactsPaths: [],
        factsOnlyTypes: ['maven'],
        factsPaths: [fresh],
      }
    })

    const generated = await generate()
    await fs.rm(existing)
    await generated.restore()

    expect(await fs.readFile(existing, 'utf8')).toBe('original')
  })

  it('leaves the facts files as they were when generation fails', async () => {
    mockRunDynamicSbomInference.mockImplementation(async () => {
      await fs.writeFile(existing, 'partial')
      await fs.writeFile(fresh, 'partial')
      throw new Error('build root failed')
    })

    await expect(generate()).rejects.toThrow('build root failed')

    expect(await fs.readFile(existing, 'utf8')).toBe('original')
    expect(existsSync(fresh)).toBe(false)
  })
})
