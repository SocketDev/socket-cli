import { saveCiReport } from './report-files.mts'
import constants from '../../constants.mts'
import { ciExitCodeState } from '../../utils/ci-exit-code.mts'
import { InputError } from '../../utils/errors.mts'
import { writeArtifactFiles } from '../scan/companion-artifacts.mts'

import type { CiReportFiles } from './report-files.mts'
import type { CiExitCodeKind } from '../../utils/ci-exit-code.mts'

export async function withSupportFile(
  support: CiReportFiles['support'],
  scan: () => Promise<void>,
): Promise<void> {
  if (!support) {
    return await scan()
  }
  let failure: CiExitCodeKind | undefined
  try {
    await scan()
  } catch (error) {
    failure = error instanceof InputError ? 'usage' : 'infrastructure'
    throw error
  } finally {
    const { scanId } = support
    const result = constants.abortSignal.aborted
      ? 'interrupted'
      : (failure ?? ciExitCodeState.kind ?? (scanId ? 'complete' : 'no-scan'))
    // Only share known fields. Error text can contain secrets and local paths.
    const content = JSON.stringify(
      {
        cliVersion: constants.ENV.INLINED_SOCKET_CLI_VERSION,
        scanId:
          scanId && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(scanId)
            ? scanId
            : null,
        result,
      },
      null,
      2,
    )
    await saveCiReport(() =>
      writeArtifactFiles([{ path: support.path, content: content + '\n' }]),
    )
  }
}
