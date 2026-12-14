import path from 'node:path'

import { convertCondaToRequirements } from './convert-conda-to-requirements.mts'
import { outputRequirements } from './output-requirements.mts'
import { errorMessage } from '../../utils/errors.mts'
import { checkSocketJsonPathInside } from '../../utils/socket-json-paths.mts'

import type { OutputKind } from '../../types.mts'
import type { ManifestPathSource } from '../../utils/socket-json-paths.mts'

export async function handleManifestConda({
  auto = false,
  cwd,
  filename,
  filenameSource = 'default',
  out,
  outSource = 'default',
  outputKind,
  verbose,
}: {
  cwd: string
  filename: string
  filenameSource?: ManifestPathSource | undefined
  out: string
  outSource?: ManifestPathSource | undefined
  outputKind: OutputKind
  verbose: boolean
  auto?: boolean | undefined
}): Promise<boolean> {
  const inputPath = filename === '-' ? filename : path.resolve(cwd, filename)
  const outPath = out === '-' ? out : path.resolve(cwd, out)

  for (const [resolved, value, source, flag, setting] of [
    [inputPath, filename, filenameSource, '--file', 'infile'],
    [outPath, out, outSource, '--out', 'outfile'],
  ] as const) {
    if (source === 'cli' || resolved === '-') {
      continue
    }
    const checked = checkSocketJsonPathInside({
      cwd,
      flag: auto ? undefined : flag,
      resolved,
      setting:
        source === 'socket.json'
          ? `defaults.manifest.conda.${setting}`
          : undefined,
      value,
    })
    if (!checked.ok) {
      // eslint-disable-next-line no-await-in-loop -- Report the first invalid path.
      await outputRequirements(checked, outputKind, '-')
      return false
    }
  }

  const result = await convertCondaToRequirements(inputPath, cwd, verbose)
  try {
    await outputRequirements(result, outputKind, outPath, outSource !== 'cli')
    return result.ok
  } catch (error) {
    await outputRequirements(
      {
        ok: false,
        message: 'Manifest Generation Failed',
        cause: errorMessage(error),
      },
      outputKind,
      '-',
    )
    return false
  }
}
