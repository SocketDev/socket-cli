import { execFile, execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { Writable } from 'node:stream'

import { encodePng } from '@termless/core'
import UPNG from 'upng-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cachedDownload } from '../../../../../src/sea/download-cache.mts'

vi.mock('node:child_process', async original => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: vi.fn(),
  execFileSync: vi.fn(),
}))
vi.mock('../../../../../src/sea/download-cache.mts', () => ({
  cachedDownload: vi.fn(),
}))

function png(width = 1, value = 50) {
  return Buffer.from(
    encodePng({
      width,
      height: 1,
      data: Uint8Array.from({ length: width * 4 }, (_, i) =>
        i % 4 === 3 ? 255 : value,
      ),
    }),
  )
}

function withBackground(bytes: Buffer) {
  const chunk = Buffer.alloc(18)
  chunk.writeUInt32BE(6)
  chunk.write('bKGD', 4)
  return Buffer.concat([bytes.subarray(0, 33), chunk, bytes.subarray(33)])
}

const load = () =>
  import('../../../../../src/commands/optimize/images/codecs/oxipng.mts')
const extractor = vi.mocked(execFileSync)
const download = vi.mocked(cachedDownload)

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  extractor.mockReturnValue(Buffer.from('fixture executable'))
  download.mockResolvedValue(Buffer.from('fixture archive'))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function simulateOxipng(result: Buffer | Error) {
  const chunks: Buffer[] = []
  const stdin = new Writable({
    write(chunk: Buffer, _, done) {
      chunks.push(chunk)
      done()
    },
  })
  vi.mocked(execFile).mockImplementation(((
    _file,
    _args,
    _options,
    callback,
  ) => {
    stdin.once('finish', () => {
      if (result instanceof Error) {
        callback(result)
      } else {
        callback(null, result)
      }
    })
    return Object.assign(new EventEmitter(), { stdin })
  }) as typeof execFile)
  return chunks
}

it('downloads and extracts the correct member and clears the temp dir on exit', async () => {
  const { extractOxipng, oxipngRelease } = await load()
  const before = new Set(process.listeners('exit'))
  const binary = await extractOxipng()
  const release = oxipngRelease()
  expect(download).toHaveBeenCalledWith(
    release.url,
    expect.objectContaining({ algorithm: 'sha256', digest: release.digest }),
    expect.any(Function),
  )
  expect(extractor).toHaveBeenCalledWith(
    expect.stringMatching(/tar(?:\.exe)?$/),
    ['-xOf', expect.any(String), release.member],
    expect.objectContaining({ maxBuffer: 16 * 1024 * 1024 }),
  )
  expect(readFileSync(binary, 'utf8')).toBe('fixture executable')
  const cleanup = process
    .listeners('exit')
    .find(listener => !before.has(listener))!
  process.removeListener('exit', cleanup)
  cleanup()
  expect(existsSync(path.dirname(binary))).toBe(false)
})

it('uses native Windows tar and clears failed extraction files', async () => {
  const { extractOxipng } = await load()
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  const failure = new Error('bad archive')
  extractor.mockImplementation(() => {
    throw failure
  })
  vi.stubEnv('SystemRoot', path.resolve('Windows'))
  try {
    Object.defineProperty(process, 'platform', { ...original, value: 'win32' })
    await expect(extractOxipng()).rejects.toBe(failure)
    const [tar, args] = extractor.mock.calls[0]!
    expect(tar).toBe(
      path.join(process.env['SystemRoot']!, 'System32', 'tar.exe'),
    )
    expect(existsSync(path.dirname((args as string[])[1]!))).toBe(false)
  } finally {
    Object.defineProperty(process, 'platform', original)
  }
})

it('propagates download failures and retries the next PNG', async () => {
  const { optimizeLosslessPng } = await load()
  const fetch = vi.spyOn(globalThis, 'fetch')
  fetch.mockResolvedValueOnce(new Response('', { status: 503 }))
  fetch.mockResolvedValueOnce(new Response('archive'))
  download.mockImplementation(
    async (_url, _options, getBytes) => await getBytes(),
  )
  const original = png()
  simulateOxipng(original)
  await expect(optimizeLosslessPng(original)).rejects.toThrow('503')
  await expect(optimizeLosslessPng(original)).resolves.toEqual(original)
  expect(download).toHaveBeenCalledTimes(2)
})

it('writes the input to Oxipng and retains PNG background and display options', async () => {
  const { optimizeLosslessPng } = await load()
  const original = withBackground(png())
  const result = simulateOxipng(original)
  await expect(optimizeLosslessPng(original, 'zopfli')).resolves.toEqual(
    original,
  )
  expect(Buffer.concat(result)).toEqual(original)
  expect(execFile).toHaveBeenCalledWith(
    expect.any(String),
    [
      '-o',
      '6',
      '-z',
      '--zi',
      '15',
      '--keep',
      'bKGD,pHYs,sRGB',
      '--np',
      '--quiet',
      '--stdout',
      '-',
    ],
    expect.objectContaining({ encoding: 'buffer' }),
    expect.any(Function),
  )
  simulateOxipng(png())
  await expect(optimizeLosslessPng(original)).rejects.toThrow(
    'display metadata changed',
  )
})

it('keeps smaller equivalent pixels and reports worker errors', async () => {
  const { optimizeLosslessPng } = await load()
  const candidate = png()
  const emptyIdat = Buffer.alloc(12)
  emptyIdat.write('IDAT', 4)
  emptyIdat.writeUInt32BE(0x35af061e, 8)
  const original = Buffer.concat([
    candidate.subarray(0, -12),
    emptyIdat,
    candidate.subarray(-12),
  ])
  simulateOxipng(candidate)
  await expect(optimizeLosslessPng(original)).resolves.toEqual(candidate)
  const failure = new Error('Oxipng failed')
  simulateOxipng(failure)
  await expect(optimizeLosslessPng(original)).rejects.toBe(failure)
})

it('rejects an undecodable candidate, changed size, and an image with no frame', async () => {
  const { assertSamePngPixels, decodePngRgba } = await load()
  expect(() => assertSamePngPixels(png(), Buffer.from('bad'))).toThrow(
    'Cannot decode',
  )
  expect(() => assertSamePngPixels(png(), png(2))).toThrow('dimensions changed')
  vi.spyOn(UPNG, 'toRGBA8').mockReturnValueOnce([])
  expect(() => decodePngRgba(png())).toThrow('no frame')
})

it('keeps PNGs whose metadata cannot be verified without using the worker', async () => {
  const { optimizeLosslessPng } = await load()
  const source = png()
  source[24] = 16
  expect(await optimizeLosslessPng(source)).toEqual(source)
  expect(download).not.toHaveBeenCalled()
})
