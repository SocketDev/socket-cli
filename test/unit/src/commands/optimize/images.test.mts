import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { encodePng } from '@termless/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { assertSamePngPixels } from '../../../../../src/commands/optimize/images/codecs/oxipng.mts'
import { runImageCommand } from '../../../../../src/commands/optimize/images/command.mts'
import { optimizeImages } from '../../../../../src/commands/optimize/images/optimize.mts'
import { assertSvgPixels } from '../../../../../src/commands/optimize/images/render.mts'
import {
  csvCell,
  imageCsv,
  imageTable,
  saveImageCsv,
} from '../../../../../src/commands/optimize/images/report.mts'
import { logger } from '../../../../../src/utils/logger.mts'

const svg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24">\n  <path fill="#ffffff" d="M0.125 0.125L20 20H0Z"/>\n</svg>',
)
const png = (alpha: number) =>
  encodePng({ width: 1, height: 1, data: Uint8Array.of(11, 22, 33, alpha) })

let dir: string

beforeEach(async () => {
  dir = await realpath(
    await mkdtemp(path.join(tmpdir(), 'socket-optimize-images-')),
  )
})
afterEach(async () => {
  await rm(dir, { force: true, recursive: true })
})

it('previews nested images, writes only smaller verified files and keeps other files', async () => {
  const logo = path.join(dir, 'icons', 'logo.SVG')
  const note = path.join(dir, 'notes.txt')
  await mkdir(path.dirname(logo))
  await mkdir(path.join(dir, 'node_modules'))
  await writeFile(logo, svg)
  await writeFile(note, svg)
  await writeFile(path.join(dir, 'node_modules', 'other.svg'), svg)
  const preview = await optimizeImages(dir, false)
  expect(preview).toMatchObject([{ status: 'preview', before: svg.length }])
  expect(await readFile(logo)).toEqual(svg)
  expect(imageTable(preview, false, dir).rows[0]?.at(-1)).toBe(
    path.join('icons', 'logo.SVG'),
  )
  const written = await optimizeImages(logo, true)
  expect(written[0]?.status).toBe('saved')
  const bytes = await readFile(logo)
  expect(bytes.length).toBeLessThan(svg.length)
  expect(bytes.length).toBe(preview[0]?.after)
  await assertSvgPixels(svg, bytes)
  expect(await readFile(note)).toEqual(svg)
  expect((await optimizeImages(logo, true))[0]?.status).toBe('unchanged')
})

it.skipIf(process.platform === 'win32')(
  'never follows image links',
  async () => {
    const file = path.join(dir, 'logo.txt')
    const link = path.join(dir, 'logo.svg')
    await writeFile(file, svg)
    await symlink(file, link)
    expect(await optimizeImages(dir, true)).toEqual([])
    await expect(optimizeImages(link, true)).rejects.toThrow('symlink')
    expect(await readFile(file)).toEqual(svg)
  },
)

it('keeps unsupported SVGs and reports broken PNGs without losing later files', async () => {
  await writeFile(path.join(dir, 'bad.png'), 'invalid')
  await writeFile(path.join(dir, 'logo.svg'), svg)
  const text = svg.toString().replace('</svg>', '<text>Hello</text></svg>')
  const file = path.join(dir, 'text.svg')
  await writeFile(file, text)
  const counts: number[] = []
  const rows = await optimizeImages(dir, true, count => counts.push(count))
  expect(counts).toEqual([1, 2, 3])
  expect(rows.map(r => r.status).sort()).toEqual(['error', 'saved', 'skipped'])
  expect(await readFile(file, 'utf8')).toBe(text)
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'reports an unreadable folder and keeps processing other images',
  async () => {
    const blocked = path.join(dir, 'blocked')
    const logo = path.join(dir, 'logo.svg')
    await mkdir(blocked)
    await writeFile(logo, svg)
    await chmod(blocked, 0o000)
    try {
      const rows = await optimizeImages(dir, true)
      expect(rows).toMatchObject([
        { file: blocked, status: 'error' },
        { file: logo, status: 'saved' },
      ])
    } finally {
      await chmod(blocked, 0o700)
    }
  },
)

it.each([
  { scale: 1, size: 4001 },
  { scale: 2, size: 2001 },
])(
  'skips an SVG over the $scale× pixel limit and saves the other images',
  async ({ scale, size }) => {
    const large = path.join(dir, 'large.svg')
    const logo = path.join(dir, 'logo.svg')
    const source = svg.toString().replaceAll('"24"', `"${size}"`)
    await writeFile(large, source)
    await writeFile(logo, svg)
    const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
    const exitCode = process.exitCode
    try {
      process.exitCode = 0
      await runImageCommand(dir, true, undefined, 'json', false)
      expect(process.exitCode).toBe(0)
      expect(JSON.parse(log.mock.calls[0]![0] as string)).toMatchObject({
        results: [
          {
            file: large,
            status: 'skipped',
            before: source.length,
            after: source.length,
            message:
              `Kept your SVG. The ${scale}× check would use too much memory. ` +
              'Try a copy with up to 4 million pixels.',
          },
          { file: logo, status: 'saved' },
        ],
      })
      expect(await readFile(large, 'utf8')).toBe(source)
      expect((await readFile(logo)).length).toBeLessThan(svg.length)
    } finally {
      process.exitCode = exitCode
      log.mockRestore()
    }
  },
)

it('reports completed writes when CSV export fails', async () => {
  const logo = path.join(dir, 'logo.svg')
  await writeFile(logo, svg)
  const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
  const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
  const exitCode = process.exitCode
  try {
    await runImageCommand(
      logo,
      true,
      path.join(dir, 'missing', 'report.csv'),
      'json',
      false,
    )
    expect(process.exitCode).toBe(1)
    expect(fail).toHaveBeenCalledOnce()
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toMatchObject({
      results: [{ file: logo, status: 'saved' }],
    })
    expect((await readFile(logo)).length).toBeLessThan(svg.length)
  } finally {
    process.exitCode = exitCode
    log.mockRestore()
    fail.mockRestore()
  }
})

it('keeps Markdown stdout to the report table', async () => {
  const logo = path.join(dir, 'logo.svg')
  await writeFile(logo, svg)
  const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
  const info = vi.spyOn(logger, 'info').mockReturnValue(logger)
  try {
    await runImageCommand(logo, false, undefined, 'markdown', false)
    expect(log).toHaveBeenCalledTimes(3)
    expect(log.mock.calls.every(([line]) => String(line).includes(' | '))).toBe(
      true,
    )
    expect(info).toHaveBeenCalledWith('Use --write to apply these changes.')
  } finally {
    log.mockRestore()
    info.mockRestore()
  }
})

it('rejects a changed SVG edge and an alpha-only PNG change', async () => {
  await expect(
    assertSvgPixels(svg, Buffer.from(svg.toString().replace('20 20', '21 20'))),
  ).rejects.toThrow('pixels changed')
  expect(() => assertSamePngPixels(png(255), png(254))).toThrow(
    'pixel data changed',
  )
})

it('escapes CSV cells and never overwrites an existing file', async () => {
  expect(csvCell('=1+1')).toBe('"\'=1+1"')
  expect(csvCell('a,"b"')).toBe('"a,""b"""')
  const file = path.join(dir, 'report one.csv')
  const rows = [
    {
      file: 'a,b.svg',
      before: 100,
      after: 75,
      status: 'preview' as const,
      message: '0 changed pixels',
    },
  ]
  expect(imageCsv(rows)).toContain(
    '"a,b.svg",100,75,25,25.0,preview,"0 changed pixels"\r\n',
  )
  expect(await saveImageCsv(rows, file)).toBe(file)
  await expect(saveImageCsv([], file)).rejects.toThrow('exists')
  expect(await readFile(file, 'utf8')).toBe(imageCsv(rows))
  await expect(saveImageCsv([], file + '.svg')).rejects.toThrow('.csv')
})

it('sorts by filename naturally, then by folder, in the table, details and CSV', async () => {
  const files = ['logo1.svg', 'logo01.svg', 'logo2.svg', 'logo10.svg']
  const folders = ['set10', 'set2']
  await Promise.all(
    folders.map(async folder => {
      await mkdir(path.join(dir, folder))
      await Promise.all(
        files.map(file => writeFile(path.join(dir, folder, file), svg)),
      )
    }),
  )
  const rows = await optimizeImages(dir, false)
  const names = files.flatMap(file =>
    ['set2', 'set10'].map(folder => path.join(folder, file)),
  )
  const expected = names.map(name => path.join(dir, name))
  expect(rows.map(row => row.file)).toEqual(expected)
  const table = imageTable(rows, false, dir)
  expect(table.rows.map(row => row.at(-1))).toEqual(names)
  expect(table.detail(2)).toContain(expected[2]!)
  const csv = imageCsv(rows).trim().split('\r\n').slice(1)
  expect(csv.map(line => line.split('"')[1])).toEqual(expected)
})

it('shows units and readiness while keeping exact byte counts for small changes and exports', () => {
  const row = {
    file: path.join(dir, 'logo2.png'),
    before: 268569,
    after: 224898,
    status: 'preview' as const,
    message: '0 changed pixels',
  }
  const table = imageTable([row], false, dir)
  expect(table.rows[0]?.map(value => value.trim())).toEqual([
    '268.6 kB',
    '224.9 kB',
    '16.3%',
    'ready',
    'logo2.png',
  ])
  expect(table.detail(0)).toContain('268569 → 224898 bytes')
  expect(table.summary).toContain('43.7 kB smaller')
  expect(imageCsv([row])).toContain(',268569,224898,43671,16.3,preview,')
  const close = imageTable([{ ...row, after: 268568 }], false, dir)
  expect(close.rows[0]?.slice(0, 2)).toEqual(['268569 B', '268568 B'])
  expect(close.summary).toContain('1 B smaller')
})
