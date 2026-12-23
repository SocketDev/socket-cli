import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { encodePng } from '@termless/core'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

import { pngSkipReason } from '../../../../scripts/assets/codecs/png-format.mts'
import { readImageSource } from '../../../../scripts/assets/codecs/read.mts'
import {
  checkSvg,
  needsOriginalMarkup,
} from '../../../../scripts/assets/codecs/svg.mts'
import { writeAssetAtomically } from '../../../../scripts/assets/codecs/write.mts'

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

it('checks the source before an atomic replacement', async ({
  onTestFinished,
}) => {
  const root = await directory(onTestFinished)
  const file = path.join(root, 'logo.png')
  const failure = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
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
