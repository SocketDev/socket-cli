import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cmdOptimize } from '../../../../../src/commands/optimize/cmd-optimize.mts'
import { runImageCommand } from '../../../../../src/commands/optimize/images/command.mts'
import constants from '../../../../../src/constants.mts'
import { withNativeUi } from '../../../../../src/sea/native-ui.mts'
import { logger } from '../../../../../src/utils/logger.mts'

vi.mock('../../../../../src/sea/native-ui.mts', () => ({
  withNativeUi: vi.fn(),
}))
vi.mock('../../../../../src/utils/terminal/session.mts', async original => ({
  ...(await original<
    typeof import('../../../../../src/utils/terminal/session.mts')
  >()),
  canUseNativeUi: () => true,
}))

let folder: string
let exitCode: typeof process.exitCode
const logo =
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path fill="#ffffff" d="M0 0 L10 10 Z"/></svg>'

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'socket-image-command-'))
  exitCode = process.exitCode
  process.exitCode = undefined
  vi.spyOn(logger, 'log').mockReturnValue(logger)
  vi.spyOn(logger, 'fail').mockReturnValue(logger)
})

afterEach(async () => {
  process.exitCode = exitCode
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(folder, { recursive: true, force: true })
})

it.each([
  [['--write'], 'Use --images with --write or --csv'],
  [['--images', '--pin'], 'no dependency flags'],
  [['--images', '--write'], 'Choose a file or folder'],
  [
    ['--images', '--dry-run', '--write', '.'],
    'Choose either --dry-run or --write',
  ],
  [['--images', '--csv', 'report.txt'], 'Use --csv with a new .csv file path'],
] as const)('rejects incompatible image flags %j', async (args, reason) => {
  await cmdOptimize.run(args, import.meta, { parentName: 'socket' })
  expect(process.exitCode).toBe(1)
  expect(logger.fail).toHaveBeenCalledWith(expect.stringContaining(reason))
})

it('routes the image flags from the CLI to the optimizer', async () => {
  const file = path.join(folder, 'logo.svg')
  await writeFile(file, logo)
  await cmdOptimize.run(['--images', file, '--json'], import.meta, {
    parentName: 'socket',
  })
  const report = vi
    .mocked(logger.log)
    .mock.calls.map(([value]) => String(value))
    .find(line => line.startsWith('{"write"'))!
  expect(JSON.parse(report)).toMatchObject({
    write: false,
    results: [{ status: 'preview' }],
  })
})

it('reports an empty scan and refuses to overwrite a report', async () => {
  const csv = path.join(folder, 'report.csv')
  await runImageCommand(folder, false, csv, 'text', false)
  expect(logger.log).toHaveBeenCalledWith('Saved ' + csv)
  expect(logger.log).toHaveBeenCalledWith('No PNG or SVG files found.')
  await expect(
    runImageCommand(folder, false, csv, 'text', false),
  ).rejects.toThrow('file exists')
})

it('runs the native report, tracks progress and writes CSV even with an image error', async () => {
  const csv = path.join(folder, 'report.csv')
  const file = path.join(folder, 'broken.png')
  await writeFile(file, 'bad png')
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  vi.spyOn(process, 'stderr', 'get').mockReturnValue(
    Object.create(process.stderr, { isTTY: { value: true } }),
  )
  const start = vi
    .spyOn(constants.spinner, 'start')
    .mockReturnValue(constants.spinner)
  const stop = vi
    .spyOn(constants.spinner, 'stop')
    .mockReturnValue(constants.spinner)
  const showImageReport = vi.fn(async (_table, save) => await save(csv))
  vi.mocked(withNativeUi).mockImplementationOnce(use =>
    use({ showImageReport } as never),
  )
  await runImageCommand(folder, false, undefined, 'text', true)
  expect(start).toHaveBeenCalledWith('Checking image 1…')
  expect(stop).toHaveBeenCalledOnce()
  expect(showImageReport).toHaveBeenCalledOnce()
  expect(await readFile(csv, 'utf8')).toContain('broken.png')
  expect(logger.log).toHaveBeenCalledWith('Saved ' + csv)
  expect(process.exitCode).toBe(1)
})

it('reports a broken image in plain text without opening the TUI', async () => {
  await writeFile(path.join(folder, 'broken.png'), 'bad png')
  await runImageCommand(folder, false, undefined, 'text', false)
  expect(process.exitCode).toBe(1)
  expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('broken.png'))
})
