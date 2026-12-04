import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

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
    const requirements = { pip: 'requests==2.0' }
    vi.mocked(convertCondaToRequirements).mockResolvedValue(requirements as any)

    await handleManifestConda({
      cwd: '/project',
      filename: 'environment.yml',
      out: 'generated/requirements.txt',
      outputKind: 'json' as any,
      verbose: true,
    })

    expect(convertCondaToRequirements).toHaveBeenCalledWith(
      'environment.yml',
      '/project',
      true,
    )
    expect(outputRequirements).toHaveBeenCalledWith(
      requirements,
      'json',
      path.resolve('/project', 'generated', 'requirements.txt'),
    )
  })

  it('keeps stdout and absolute output paths unchanged', async () => {
    vi.mocked(convertCondaToRequirements).mockResolvedValue({} as any)

    await handleManifestConda({
      cwd: '/project',
      filename: '-',
      out: '-',
      outputKind: 'text' as any,
      verbose: false,
    })
    await handleManifestConda({
      cwd: '/project',
      filename: 'environment.yml',
      out: '/tmp/requirements.txt',
      outputKind: 'text' as any,
      verbose: false,
    })

    expect(outputRequirements).toHaveBeenNthCalledWith(1, {}, 'text', '-')
    expect(outputRequirements).toHaveBeenNthCalledWith(
      2,
      {},
      'text',
      path.resolve('/tmp/requirements.txt'),
    )
  })
})
