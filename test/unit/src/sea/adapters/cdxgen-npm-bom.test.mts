import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, it, vi } from 'vitest'

import {
  createCdxgenNpmBom,
  parseCdxgenNpmRequest,
  writeCdxgenNpmBom,
} from '../../../../../src/sea/adapters/cdxgen-npm-bom.mts'

const isolatedRoot = path.resolve('fixture-isolated')
const originalRoot = path.resolve('fixture-original')
const nearbyPath = path.join(`${isolatedRoot}-other`, 'entry.js')
const restored = (...parts: string[]) => path.join(originalRoot, ...parts)

it('rewrites staged paths in properties and evidence while preserving unrelated values', async () => {
  const bomJson = {
    bomFormat: 'CycloneDX',
    components: [
      {
        properties: [
          {
            name: 'SrcFile',
            value: path.join(isolatedRoot, 'package-lock.json'),
          },
          {
            name: 'cdx:npm:binPaths',
            value: `bin/cli.mjs, ${nearbyPath}, ${isolatedRoot}`,
          },
          { name: 'unrelated', value: isolatedRoot },
        ],
        evidence: {
          identity: { concludedValue: 'package.json' },
          occurrences: [{ location: 'src/index.mjs', value: nearbyPath }],
        },
      },
    ],
  }
  const create = vi.fn(async () => ({ bomJson }))
  const text = await createCdxgenNpmBom(create, isolatedRoot, originalRoot)
  expect(create).toHaveBeenCalledExactlyOnceWith(
    isolatedRoot,
    expect.objectContaining({
      projectType: ['npm'],
      installDeps: false,
      recurse: false,
      deep: false,
      specVersion: 1.6,
    }),
  )
  expect(text.endsWith('\n')).toBe(true)
  expect(JSON.parse(text)).toEqual({
    bomFormat: 'CycloneDX',
    components: [
      {
        properties: [
          { name: 'SrcFile', value: restored('package-lock.json') },
          {
            name: 'cdx:npm:binPaths',
            value: [restored('bin', 'cli.mjs'), nearbyPath, originalRoot].join(
              ', ',
            ),
          },
          { name: 'unrelated', value: isolatedRoot },
        ],
        evidence: {
          identity: { concludedValue: restored('package.json') },
          occurrences: [
            { location: restored('src', 'index.mjs'), value: nearbyPath },
          ],
        },
      },
    ],
  })
})

it('rejects a partial BOM and preserves console output and handlers', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const log = console.log
  const error = console.error
  try {
    await expect(
      createCdxgenNpmBom(
        async () => {
          console.warn(
            'Unable to parse %s. The resulting SBOM would be incomplete.',
            'package-lock',
          )
          return { bomJson: { components: [] } }
        },
        isolatedRoot,
        originalRoot,
      ),
    ).rejects.toThrow('refusing an incomplete SBOM')
    expect(warn).toHaveBeenCalledOnce()
    expect(console.warn).toBe(warn)
    expect(console.log).toBe(log)
    expect(console.error).toBe(error)
  } finally {
    warn.mockRestore()
  }
})

it('rejects a missing BOM and restores output after a generator error', async () => {
  const log = console.log
  await expect(
    createCdxgenNpmBom(async () => undefined, isolatedRoot, originalRoot),
  ).rejects.toThrow('did not produce an npm BOM')
  const failure = new Error('Fixture generator failure')
  await expect(
    createCdxgenNpmBom(
      async () => {
        throw failure
      },
      isolatedRoot,
      originalRoot,
    ),
  ).rejects.toBe(failure)
  expect(console.log).toBe(log)
})

it.each([
  undefined,
  [],
  { sourceRoot: 'fixture', outputPath: '-' },
  { projectPath: 'fixture', sourceRoot: 'fixture', outputPath: 1 },
])('rejects an invalid worker request %j', request => {
  expect(() => parseCdxgenNpmRequest(request)).toThrow(
    'Invalid Socket cdxgen Worker request',
  )
})

const bomJson = { bomFormat: 'CycloneDX', components: [] }

async function createFixtureBom() {
  return { bomJson }
}

async function loadFixtureBom() {
  return createFixtureBom
}

it('validates a staged project before loading cdxgen and writes its complete BOM', async ({
  onTestFinished,
}) => {
  const projectPath = await mkdtemp(path.join(tmpdir(), 'socket-cdxgen-bom-'))
  onTestFinished(() => rm(projectPath, { force: true, recursive: true }))
  const lock = path.join(projectPath, 'package-lock.json')
  const outputPath = path.join(projectPath, 'bom.json')
  await writeFile(path.join(projectPath, 'package.json'), '{}')
  await writeFile(lock, '{"lockfileVersion":2}')
  const request = parseCdxgenNpmRequest({
    outputPath,
    projectPath,
    sourceRoot: originalRoot,
  })
  const load = vi.fn(loadFixtureBom)
  await expect(writeCdxgenNpmBom(request, load)).rejects.toThrow(
    'supports package-lock versions 1 and 3 only',
  )
  expect(load).not.toHaveBeenCalled()
  await writeFile(lock, '{"lockfileVersion":3,"packages":{"":{}}}')
  await writeCdxgenNpmBom(request, load)
  expect(load).toHaveBeenCalledOnce()
  expect(JSON.parse(await readFile(outputPath, 'utf8'))).toEqual(bomJson)
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  try {
    await writeCdxgenNpmBom({ ...request, outputPath: '-' }, load)
    expect(stdout).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify(bomJson, null, 2) + '\n',
    )
  } finally {
    stdout.mockRestore()
  }
})
