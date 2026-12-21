import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { encodePng } from '@termless/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { assertSamePngPixels } from '../../../../../src/commands/optimize/images/codecs/oxipng.mts'
import { writeAssetAtomically } from '../../../../../src/commands/optimize/images/codecs/write.mts'
import {
  imageSession,
  runImageCommand,
} from '../../../../../src/commands/optimize/images/command.mts'
import {
  imageErrorMessage,
  optimizeImages,
} from '../../../../../src/commands/optimize/images/optimize.mts'
import { loadImagePreview } from '../../../../../src/commands/optimize/images/preview.mts'
import { assertSvgPixels } from '../../../../../src/commands/optimize/images/render.mts'
import {
  csvCell,
  imageCsv,
  imageTable,
  saveImageCsv,
} from '../../../../../src/commands/optimize/images/report.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import {
  defaultImageSort,
  nextImageSort,
} from '../../../../../src/utils/terminal/image-report.mts'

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

it('shows only the supplied title and each individual failure in the dialog', () => {
  const error = Object.assign(
    new AggregateError(
      [new Error('First file.'), 'Second file.'],
      'Check failed.',
    ),
    { title: 'Image check' },
  )
  const message = imageErrorMessage(error)
  const table = imageTable(
    [{ file: 'logo.svg', before: 10, after: 10, status: 'error', message }],
    false,
    dir,
    'interactive',
  )
  expect(table.reason(0)).toBe(
    'Image check\nCheck failed.\n• First file.\n• Second file.',
  )
  expect(imageErrorMessage(new Error('One error.'))).toBe('One error.')
})

it('sorts on exact sizes and rates, with stable ties and empty files', () => {
  const rows = [10001, 10004, 0, 10003].map((before, i) => ({
    before,
    after: before ? 5000 : 0,
    file: i + '.png',
    status: 'preview' as const,
    message: '',
  }))
  const table = imageTable(rows, false, dir, 'interactive')
  const order = (column: number) =>
    table.sorted({ column, descending: true }).order
  expect(order(0)).toEqual([1, 3, 0, 2])
  expect(order(1)).toEqual([0, 1, 3, 2])
  expect(order(2)).toEqual([1, 3, 0, 2])
  expect(table.order).toEqual([0, 1, 2, 3])
})

it('sorts by one column and keeps ties in file order', () => {
  const rows = [30, 10, 10, 20].map((after, i) => ({
    after,
    before: after,
    file: i + '.svg',
    status: i === 2 ? ('error' as const) : ('skipped' as const),
    message: '',
  }))
  const table = imageTable(rows, false, dir, 'interactive')
  const initial = table.sorted(defaultImageSort)
  expect(initial.order).toEqual([1, 2, 3, 0])
  const descending = nextImageSort(initial.sort, 1)
  expect(table.sorted(descending).order).toEqual([0, 3, 1, 2])
  const status = nextImageSort(descending, 3)
  expect(table.sorted(status).order).toEqual([0, 1, 3, 2])
  expect(table.sorted(nextImageSort(status, 3)).order).toEqual([2, 0, 1, 3])
  let sort = defaultImageSort
  for (const column of [0, 1, 2, 3, 4]) {
    for (let click = 0; click < 2; click++) {
      sort = nextImageSort(sort, column)
      const model = table.sorted(sort)
      for (const compact of [false, true]) {
        const active = model
          .columns(compact)
          .filter(i => /[↑↓]/u.test(model.headers[i]!))
        expect(active).toEqual([column])
      }
    }
  }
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
    await expect(writeAssetAtomically(link, '<svg/>', svg)).rejects.toThrow(
      'File changed',
    )
    expect(await realpath(link)).toBe(file)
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
  expect(rows.find(row => row.file === file)?.message).toContain(
    'fonts in SVG text',
  )
  expect(await readFile(file, 'utf8')).toBe(text)
  expect(await loadImagePreview(file)).toBeUndefined()
  expect(await loadImagePreview(path.join(dir, 'logo.svg'))).toMatchObject({
    originalWidth: 24,
    originalHeight: 24,
  })
})

it('honors the same file size limit for scans and thumbnails', async () => {
  const file = path.join(dir, 'large.png')
  await writeFile(file, svg)
  expect(await loadImagePreview(file)).toBeUndefined()
  const size = 32 * 1024 * 1024 + 1
  await truncate(file, size)
  expect(await optimizeImages(file, true)).toMatchObject([
    {
      before: size,
      after: size,
      status: 'skipped',
      message: 'File exceeds 32 MiB.',
    },
  ])
  expect(await loadImagePreview(file)).toBeUndefined()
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
    '268.57 kB',
    '224.90 kB',
    '16.3%',
    'ready',
    'logo2.png',
  ])
  expect(table.detail(0)).toBe(
    row.file +
      '\n268.57\u00a0kB → 224.90\u00a0kB\nThe smaller file passed the pixel check.',
  )
  const unchanged = imageTable(
    [
      {
        ...row,
        before: 125,
        after: 125,
        status: 'unchanged',
        message: 'No smaller verified file.',
      },
    ],
    false,
    dir,
  )
  expect(unchanged.detail(0)).toBe(
    row.file + '\n0.13\u00a0kB\nNo smaller verified file.',
  )
  expect(table.summary).toContain('43.67 kB smaller')
  expect(imageCsv([row])).toContain(',268569,224898,43671,16.3,preview,')
  const close = imageTable([{ ...row, after: 268568 }], false, dir)
  expect(close.rows[0]?.slice(0, 2)).toEqual(['268569 B', '268568 B'])
  expect(close.summary).toContain('1 B smaller')
})

it('saves copies only in the chosen folder and never writes in dry-run mode', async () => {
  const folder = path.join(dir, 'copies')
  await mkdir(folder)
  const first = path.join(dir, 'a.svg')
  const second = path.join(dir, 'b.svg')
  await writeFile(first, svg)
  await writeFile(second, svg)
  const rows = await optimizeImages(dir, false)
  const dry = imageSession(rows, false, dir, true)
  expect(dry.table.action(0)).toBeUndefined()
  await dry.update(0, 'save', folder)
  expect(await readdir(folder)).toEqual([])
  expect(await readFile(first)).toEqual(svg)
  const session = imageSession(rows, false, dir, false)
  expect(session.table.action(0)).toBe('save')
  await session.update(0, 'save')
  expect(session.table.action(0)).toBe('save')
  await session.update(0, 'save', folder)
  expect(session.table.action(0)).toBeUndefined()
  expect(session.table.summary).toContain('left to save')
  expect(rows.map(row => row.status)).toEqual(['saved', 'preview'])
  expect(imageCsv(rows)).toContain(',saved,')
  expect(await readFile(first)).toEqual(svg)
  expect((await readFile(path.join(folder, 'a.svg'))).length).toBeLessThan(
    svg.length,
  )
  expect(await readFile(second)).toEqual(svg)
  await session.update(1, 'save', folder)
  expect(session.table.summary).toContain('saved')
})

it('discards a staged replacement when the source has changed', async () => {
  const file = path.join(dir, 'logo.svg')
  const edited = svg.toString().replace('20 20', '21 20')
  await writeFile(file, edited)
  await expect(writeAssetAtomically(file, '<svg/>', svg)).rejects.toThrow(
    'File changed',
  )
  expect(await readFile(file, 'utf8')).toBe(edited)
  expect(await readdir(dir)).toEqual(['logo.svg'])
})

it('rejects same-size edits after preview and rechecks without writing', async () => {
  const file = path.join(dir, 'logo.svg')
  await writeFile(file, svg)
  const rows = await optimizeImages(dir, false)
  const session = imageSession(rows, false, dir, false)
  const changed = Buffer.from(svg.toString().replace('20 20', '21 20'))
  await writeFile(file, changed)
  await session.update(0, 'save', dir)
  expect(session.table.detail(0)).toContain('File changed')
  expect(session.table.action(0)).toBe('check')
  await session.update(0, 'check')
  expect(await readFile(file)).toEqual(changed)
  expect(session.table.action(0)).toBe('save')
  const folder = path.join(dir, 'out')
  await mkdir(folder)
  await session.update(0, 'save', folder)
  await assertSvgPixels(changed, await readFile(path.join(folder, 'logo.svg')))
  expect(await readFile(file)).toEqual(changed)
})

it('rechecks skipped files without writing even after --write', async () => {
  const file = path.join(dir, 'logo.svg')
  const original = svg.toString().replace('</svg>', '<text>Hello</text></svg>')
  await writeFile(file, original)
  const rows = await optimizeImages(dir, true)
  const session = imageSession(rows, true, dir, false)
  expect(session.table.action(0)).toBe('check')
  await session.update(0, 'save', dir)
  expect(await readFile(file, 'utf8')).toBe(original)
  await writeFile(file, svg)
  await session.update(0, 'check')
  expect(session.table.action(0)).toBe('save')
  expect(await readFile(file)).toEqual(svg)
})

it('saves all remaining eligible files, protecting edits and continuing after a failed check', async () => {
  const files = ['a.svg', 'b.svg', 'c.svg', 'd.svg'].map(name =>
    path.join(dir, name),
  )
  const text = svg.toString().replace('</svg>', '<text>Hello</text></svg>')
  await Promise.all(
    files.map((file, i) => writeFile(file, i === 3 ? text : svg)),
  )
  const rows = await optimizeImages(dir, false)
  const dry = imageSession(rows, false, dir, true)
  expect(dry.table.saveAll).toBe('')
  const folder = path.join(dir, 'copies')
  await mkdir(folder)
  await dry.update(0, 'all', folder)
  expect(await readdir(folder)).toEqual([])
  expect(await readFile(files[0]!)).toEqual(svg)
  const session = imageSession(rows, false, dir, false)
  expect(session.table.eligible).toBe(3)
  await session.update(0, 'save', folder)
  expect(session.table.eligible).toBe(2)
  const edit = svg.toString().replace('20 20', '21 20')
  await writeFile(files[1]!, edit)
  const previous = session.table
  await session.update(3, 'all', folder)
  // A sort during a batch must agree with the rows still on screen.
  const sorted = previous.sorted({ column: 3, descending: false })
  expect(sorted.order).toEqual([1, 2, 0, 3])
  expect(sorted.status(0)).toBe('preview')
  expect(rows.map(row => row.status)).toEqual([
    'saved',
    'error',
    'saved',
    'skipped',
  ])
  expect(session.table.eligible).toBe(0)
  expect(await readFile(files[1]!, 'utf8')).toBe(edit)
  expect(await readFile(files[3]!, 'utf8')).toBe(text)
  expect((await readdir(folder)).sort()).toEqual(['a.svg', 'c.svg'])
  await assertSvgPixels(svg, await readFile(path.join(folder, 'c.svg')))
  expect(await readFile(files[2]!)).toEqual(svg)
})

it('keeps subfolders and refuses links and existing copies', async () => {
  const src = path.join(dir, 'src')
  const dest = path.join(dir, 'dest')
  await mkdir(src)
  await mkdir(dest)
  await Promise.all(
    ['a', 'b', 'c', 'd'].map(async part => {
      await mkdir(path.join(src, part))
      await writeFile(path.join(src, part, 'logo.svg'), svg)
    }),
  )
  await mkdir(path.join(dest, 'c'))
  await writeFile(path.join(dest, 'c', 'logo.svg'), 'keep me')
  await mkdir(path.join(dir, 'outside'))
  await symlink(path.join(dir, 'outside'), path.join(dest, 'd'), 'junction')
  const rows = await optimizeImages(src, false)
  await imageSession(rows, false, src, false).update(0, 'all', dest)
  expect(rows.map(row => row.status)).toEqual([
    'saved',
    'saved',
    'error',
    'error',
  ])
  expect(await readFile(path.join(dest, 'a', 'logo.svg'))).toEqual(
    await readFile(path.join(dest, 'b', 'logo.svg')),
  )
  expect(await readFile(path.join(dest, 'c', 'logo.svg'), 'utf8')).toBe(
    'keep me',
  )
  expect(await readdir(path.join(dir, 'outside'))).toEqual([])
})

it('formats huge image sizes and gives no thumbnail file for a directory diagnostic', async () => {
  const { imageSize } = await import(
    '../../../../../src/utils/terminal/image-report.mts'
  )
  expect(imageSize(1_200_000_000)).toBe('1.20 GB')
  const table = imageTable(
    [
      {
        file: '/tmp/folder',
        before: 0,
        after: 0,
        status: 'error',
        message: 'Read failed',
      },
    ],
    false,
    dir,
    'interactive',
  )
  expect(table.action(0)).toBeUndefined()
  expect(table.action(99)).toBeUndefined()
})

it('disables image actions while a picker is busy and reports a failed write', async () => {
  const { imageControls } = await import(
    '../../../../../src/utils/terminal/image-report.mts'
  )
  const display = vi.fn()
  let reject!: (reason: Error) => void
  const pending = new Promise<void>((_, fail) => {
    reject = fail
  })
  const update = vi.fn(() => pending)
  const controls = imageControls(
    i => (i === 0 ? 'save' : undefined),
    () => 1,
    update,
    display,
  )
  controls.select(0)
  const first = controls.activate()
  await controls.saveAll()
  expect(update).toHaveBeenCalledExactlyOnceWith(0, 'save')
  reject(new Error('Disk full'))
  await first
  expect(display).toHaveBeenLastCalledWith('Disk full', 'save', true)
  controls.select(1)
  await controls.activate()
  expect(update).toHaveBeenCalledOnce()
})
