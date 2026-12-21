import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { convertCondaToRequirements } from '../../../../../src/commands/manifest/convert-conda-to-requirements.mts'
import { handleManifestConda } from '../../../../../src/commands/manifest/handle-manifest-conda.mts'
import { outputRequirements } from '../../../../../src/commands/manifest/output-requirements.mts'

vi.mock(
  '../../../../../src/commands/manifest/convert-conda-to-requirements.mts',
  () => ({
    convertCondaToRequirements: vi.fn(),
  }),
)
vi.mock('../../../../../src/commands/manifest/output-requirements.mts', () => ({
  outputRequirements: vi.fn(),
}))

describe('writing a converted Conda manifest', () => {
  it('converts the selected file and resolves a relative output from the project cwd', async () => {
    const requirements = {
      ok: true,
      data: { content: '', pip: 'requests==2.0' },
    } as const
    vi.mocked(convertCondaToRequirements).mockResolvedValue(requirements)

    await handleManifestConda({
      cwd: '/project',
      filename: 'environment.yml',
      filenameSource: 'cli',
      out: 'generated/requirements.txt',
      outSource: 'cli',
      outputKind: 'json',
      verbose: true,
    })

    expect(convertCondaToRequirements).toHaveBeenCalledWith(
      path.resolve('/project', 'environment.yml'),
      '/project',
      true,
    )
    expect(outputRequirements).toHaveBeenCalledWith(
      requirements,
      'json',
      path.resolve('/project', 'generated', 'requirements.txt'),
      false,
    )
  })

  it('keeps stdout and absolute output paths unchanged', async () => {
    const result = { ok: true, data: { content: '', pip: '' } } as const
    vi.mocked(convertCondaToRequirements).mockResolvedValue(result)

    await handleManifestConda({
      cwd: '/project',
      filename: '-',
      out: '-',
      outputKind: 'text',
      verbose: false,
    })
    await handleManifestConda({
      cwd: '/project',
      filename: 'environment.yml',
      filenameSource: 'cli',
      out: '/tmp/requirements.txt',
      outSource: 'cli',
      outputKind: 'text',
      verbose: false,
    })

    expect(outputRequirements).toHaveBeenNthCalledWith(
      1,
      result,
      'text',
      '-',
      true,
    )
    expect(outputRequirements).toHaveBeenNthCalledWith(
      2,
      result,
      'text',
      path.resolve('/tmp/requirements.txt'),
      false,
    )
  })
})

it.each([
  ['environment.yml', '../output.txt', 'outfile'],
  ['../environment.yml', 'requirements.txt', 'infile'],
] as const)(
  'rejects an external path selected by Conda project configuration (%s, %s)',
  async (filename, out, setting) => {
    vi.clearAllMocks()
    const cwd = await mkdtemp(path.join(tmpdir(), 'socket-conda-path-'))
    onTestFinished(() => rm(cwd, { recursive: true, force: true }))
    await expect(
      handleManifestConda({
        cwd,
        filename,
        filenameSource: 'socket.json',
        out,
        outSource: 'socket.json',
        outputKind: 'json',
        verbose: false,
      }),
    ).resolves.toBe(false)
    expect(convertCondaToRequirements).not.toHaveBeenCalled()
    expect(outputRequirements).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ok: false,
        message: 'Refused a file path chosen by socket.json',
        cause: expect.stringContaining(`defaults.manifest.conda.${setting}`),
      }),
      'json',
      '-',
    )
  },
)

it('returns a failed manifest result when the requested output cannot be written', async () => {
  const error = new Error('could not write the requested file')
  vi.mocked(convertCondaToRequirements).mockResolvedValueOnce({
    ok: true,
    data: { pip: 'requests==2.0', content: '' },
  })
  vi.mocked(outputRequirements).mockRejectedValueOnce(error)
  await expect(
    handleManifestConda({
      cwd: '/project',
      filename: 'environment.yml',
      filenameSource: 'cli',
      out: 'requirements.txt',
      outSource: 'cli',
      outputKind: 'json',
      verbose: false,
    }),
  ).resolves.toBe(false)
  expect(outputRequirements).toHaveBeenLastCalledWith(
    { ok: false, message: 'Manifest Generation Failed', cause: error.message },
    'json',
    '-',
  )
})
