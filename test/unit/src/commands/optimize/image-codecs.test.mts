import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { encodePng } from '@termless/core'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

import {
  isSlimdeerPng,
  pngSkipReason,
} from '../../../../../src/commands/optimize/images/codecs/png-format.mts'
import { readImageSource } from '../../../../../src/commands/optimize/images/codecs/read.mts'
import {
  checkSvg,
  needsOriginalMarkup,
} from '../../../../../src/commands/optimize/images/codecs/svg.mts'
import {
  saveImageCopy,
  writeAssetAtomically,
} from '../../../../../src/commands/optimize/images/codecs/write.mts'
import { optimizeImages } from '../../../../../src/commands/optimize/images/optimize.mts'
import { imageThumbnail } from '../../../../../src/commands/optimize/images/preview.mts'

vi.mock('node:fs/promises', async original => ({
  ...(await original<typeof fs>()),
}))

const png = Buffer.from(
  encodePng({ width: 1, height: 1, data: Uint8Array.of(10, 20, 30, 255) }),
)
const svg = (inside: string) =>
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4">' +
      inside +
      '</svg>',
  )

function markedPng(type: string, data: Buffer) {
  const chunk = Buffer.alloc(data.length + 12)
  chunk.writeUInt32BE(data.length)
  chunk.write(type, 4)
  data.copy(chunk, 8)
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)])
}

async function directory(
  onTestFinished: Parameters<Parameters<typeof it>[1]>[0]['onTestFinished'],
) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(tmpdir(), 'socket-image-codecs-')),
  )
  onTestFinished(() => fs.rm(root, { force: true, recursive: true }))
  return root
}

afterEach(() => vi.restoreAllMocks())

it.each(['pngdeer', 'slimdeer'])(
  'recognizes a %s marker only at its recorded size',
  name => {
    expect(
      isSlimdeerPng(
        markedPng('tEXt', Buffer.from('Software\0' + name + ' ' + png.length)),
      ),
    ).toBe(true)
    expect(
      isSlimdeerPng(markedPng('tEXt', Buffer.from('Software\0' + name + ' 0'))),
    ).toBe(false)
  },
)

it('rejects a truncated PNG and skips unsupported PNG features', async ({
  onTestFinished,
}) => {
  expect(() => pngSkipReason(png.subarray(0, -2), true)).toThrow(
    'Incomplete PNG',
  )
  const root = await directory(onTestFinished)
  const file = path.join(root, 'logo.png')
  const highDepth = Buffer.from(png)
  highDepth[24] = 16
  await fs.writeFile(file, highDepth)
  expect(await optimizeImages(file, false)).toMatchObject([
    {
      status: 'skipped',
      message: expect.stringContaining('16-bit'),
    },
  ])
  const animated = markedPng('acTL', Buffer.alloc(8))
  expect(pngSkipReason(animated, true)).toContain('animated')
  await expect(imageThumbnail(animated)).resolves.toBeUndefined()
  const huge = Buffer.from(png)
  huge.writeUInt32BE(40_000_001, 16)
  await fs.writeFile(file, huge)
  expect(await optimizeImages(file, true)).toMatchObject([
    {
      status: 'skipped',
      message: expect.stringContaining('40 million'),
    },
  ])
  await expect(imageThumbnail(huge)).resolves.toBeUndefined()
  const invalid = path.join(root, 'logo.txt')
  await fs.writeFile(invalid, png)
  await expect(optimizeImages(invalid, true)).rejects.toThrow('Choose a PNG')
  await expect(imageThumbnail(png)).resolves.toMatchObject({
    width: 1,
    height: 1,
  })
})

it.each([
  [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'no viewBox'],
  [
    Buffer.from('<?svg-config ignored?><svg viewBox="0 0 1 1"/>'),
    'XML instruction',
  ],
  [
    Buffer.concat([
      Buffer.from('<?xml version="1.0" encoding="utf-8"?>'),
      svg(''),
    ]),
    undefined,
  ],
  [svg('<g xmlns:x="urn:socket"><x:item/></g>'), 'namespaced'],
  [svg('<style>.a { fill: red }</style>'), '<style>'],
  [svg('<g onclick="void 0"/>'), 'event handlers'],
  [svg('<g style="fill: red"/>'), 'inline SVG styles'],
  [svg('<a href="#local"/>'), 'links'],
  [svg('<filter id="blur"/>'), '<filter>'],
  [svg('<!-- keep notes -->'), undefined],
  [Buffer.from([255]), 'UTF-8'],
  [Buffer.from('<!DOCTYPE svg><svg viewBox="0 0 1 1"/>'), 'DOCTYPE'],
] as const)('reports why an SVG is skipped (%#)', (source, reason) => {
  const result = checkSvg(source, true)
  if (reason === undefined) {
    expect(Buffer.isBuffer(result)).toBe(true)
  } else {
    expect(result).toContain(reason)
  }
})

it('leaves dynamic SVG semantics intact in the lightweight minifier', () => {
  const result = checkSvg(svg('<g fill="#ffffff"/>'), false)
  expect(Buffer.isBuffer(result)).toBe(true)
})

it.each(['identity', 'short', 'growth'] as const)(
  'rejects a file that changed during a read (%s)',
  async change => {
    const root = await directory(onTestFinished)
    const file = path.join(root, 'logo.png')
    await fs.writeFile(file, png)
    const handle = await fs.open(file)
    const close = vi.spyOn(handle, 'close')
    const stat = await handle.stat()
    vi.spyOn(fs, 'open').mockResolvedValueOnce(handle)
    if (change === 'identity') {
      // Large inode numbers can round back to the same value when incremented.
      vi.spyOn(handle, 'stat').mockResolvedValueOnce(
        Object.assign(stat, { ino: stat.ino === 1 ? 2 : 1 }),
      )
    } else if (change === 'short') {
      vi.spyOn(handle, 'read').mockResolvedValueOnce({
        bytesRead: 0,
        buffer: Buffer.alloc(0),
      })
    } else {
      const changed = await handle.stat()
      Object.assign(changed, { size: stat.size + 1 })
      vi.spyOn(handle, 'stat')
        .mockResolvedValueOnce(stat)
        .mockResolvedValueOnce(changed)
    }
    await expect(readImageSource(file)).rejects.toThrow('File changed')
    expect(close).toHaveBeenCalledOnce()
    await expect(readImageSource(root)).rejects.toThrow('regular file')
  },
)

it('rejects bad save paths and cleans up a partially written destination', async ({
  onTestFinished,
}) => {
  const root = await directory(onTestFinished)
  await expect(
    saveImageCopy(root, path.join('..', 'logo.png'), png),
  ).rejects.toThrow('inside the source')
  const failure = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
  vi.spyOn(fs, 'mkdir').mockRejectedValueOnce(failure)
  await expect(
    saveImageCopy(root, path.join('nested', 'logo.png'), png),
  ).rejects.toBe(failure)
  const open = vi.spyOn(fs, 'open').mockRejectedValueOnce(failure)
  await expect(saveImageCopy(root, 'logo.png', png)).rejects.toBe(failure)
  open.mockRestore()
  const file = path.join(root, 'logo.png')
  const handle = await fs.open(file, 'wx')
  vi.spyOn(handle, 'writeFile').mockRejectedValueOnce(failure)
  vi.spyOn(fs, 'open').mockResolvedValueOnce(handle)
  await expect(saveImageCopy(root, 'logo.png', png)).rejects.toBe(failure)
  await expect(fs.access(file)).rejects.toMatchObject({ code: 'ENOENT' })
  const stat = vi.spyOn(fs, 'stat').mockRejectedValueOnce(failure)
  await expect(writeAssetAtomically(file, png)).rejects.toBe(failure)
  stat.mockRestore()
  await writeAssetAtomically(file, png)
  const changed = Buffer.from(png)
  changed[30] ^= 1
  await expect(writeAssetAtomically(file, png, changed)).rejects.toThrow(
    'File changed',
  )
  expect(await fs.readdir(root)).toEqual(['logo.png'])
})

it('rejects a PNG whose declared chunk extends past the input', () => {
  const truncated = Buffer.from(png)
  truncated.writeUInt32BE(10_000, 8)
  expect(() => pngSkipReason(truncated, true)).toThrow('Incomplete PNG')
})

it('optimizes a supported PNG with the PNG worker', async ({
  onTestFinished,
}) => {
  const oxipng = await import(
    '../../../../../src/commands/optimize/images/codecs/oxipng.mts'
  )
  const worker = vi
    .spyOn(oxipng, 'optimizeLosslessPng')
    .mockResolvedValueOnce(png)
  const root = await directory(onTestFinished)
  const file = path.join(root, 'logo.png')
  await fs.writeFile(file, png)
  expect(await optimizeImages(file, false)).toMatchObject([
    { status: 'unchanged' },
  ])
  expect(worker).toHaveBeenCalledWith(png)
})

it('keeps original markup when a structural element observes the input', () => {
  expect(
    needsOriginalMarkup({
      type: 'element',
      name: 'desc',
      attributes: {},
      children: [],
    }),
  ).toBe(true)
})
