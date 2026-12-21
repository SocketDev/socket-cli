import micromatch from 'micromatch'

import type { SocketSdkSuccessResult } from '@socketsecurity/sdk'

export function filterToPregeneratedSboms(
  filepaths: string[],
  supportedFiles: SocketSdkSuccessResult<'getSupportedFiles'>['data'],
): string[] {
  const patterns: string[] = []
  for (const key of ['cdx', 'socket', 'spdx']) {
    for (const entry of Object.values(supportedFiles[key] ?? {})) {
      patterns.push(`**/${entry.pattern}`)
    }
  }
  return filepaths.filter(filepath =>
    micromatch.some(filepath, patterns, { dot: true, nocase: true }),
  )
}
