import {
  type CompanionPaths,
  writeCompanionArtifacts,
} from './companion-artifacts.mts'
import { getDiffScanVerdict } from './diff-scan-verdict.mts'
import { fetchDiffScan } from './fetch-diff-scan.mts'
import { outputDiffScan } from './output-diff-scan.mts'
import { mapDiffScanToPythonJson } from './python-diff-json.mts'
import { setCiExitCode } from '../../utils/ci-exit-code.mts'
import { errorMessage } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import { applyPrIgnoreCommands } from '../ci/pr-ignore-commands.mts'

import type { NotificationMetadata } from './notifications/report.mts'
import type { PythonDiffJsonContext } from './python-diff-json.mts'
import type { OutputKind } from '../../types.mts'
import type { PrIgnoreCommand } from '../ci/pr-ignore-commands.mts'

export async function handleDiffScan({
  companionPaths,
  depth,
  file,
  id1,
  id2,
  orgSlug,
  outputKind,
  pythonJsonContext = {},
  pythonJsonFormat = false,
  sarif = false,
  strictBlocking,
}: {
  companionPaths?: CompanionPaths | undefined
  depth: number
  file: string
  id1: string
  id2: string
  orgSlug: string
  outputKind: OutputKind
  strictBlocking: boolean
  pythonJsonFormat?: boolean | undefined
  pythonJsonContext?: PythonDiffJsonContext | undefined
  sarif?: boolean | undefined
}): Promise<void> {
  const data = await fetchDiffScan({
    id1,
    id2,
    orgSlug,
  })

  await outputDiffScan(data, {
    depth,
    file,
    outputKind,
    strictBlocking,
    sarif,
    pythonJsonFormat,
    pythonJsonContext,
  })
  if (companionPaths && Object.values(companionPaths).some(Boolean)) {
    try {
      await writeCompanionArtifacts(
        mapDiffScanToPythonJson(data, { ...pythonJsonContext, strictBlocking }),
        orgSlug,
        companionPaths,
      )
    } catch (error) {
      // The diff is already on stdout. Keep its exit code and send file errors to stderr.
      logger.fail(errorMessage(error))
      if (data.ok && !process.exitCode) {
        setCiExitCode('infrastructure')
      }
    }
  }
}

export async function handlePrDiffScan({
  externalHref,
  id1,
  id2,
  ignoreCommands = [],
  notificationContext,
  onDiffReport,
  orgSlug,
  outputKind,
  pythonJsonContext = {},
  pythonJsonFormat = false,
  strictBlocking = false,
}: {
  externalHref?: string | undefined
  ignoreCommands?: PrIgnoreCommand[] | undefined
  id1: string
  id2: string
  onDiffReport?:
    | ((
        diffScanId: string,
        outcome: {
          blocking: boolean
          incomplete: boolean
          reportUrl: string | null
        },
      ) => Promise<void>)
    | undefined
  orgSlug: string
  outputKind: OutputKind
  pythonJsonFormat?: boolean | undefined
  pythonJsonContext?: PythonDiffJsonContext | undefined
  notificationContext?: NotificationMetadata | undefined
  strictBlocking?: boolean | undefined
}): Promise<void> {
  const fetched = await fetchDiffScan({
    ...(externalHref ? { externalHref } : {}),
    id1,
    id2,
    orgSlug,
  })
  const result = applyPrIgnoreCommands(fetched, ignoreCommands)
  await outputDiffScan(result, {
    depth: 2,
    file: '',
    outputKind,
    strictBlocking,
    pythonJsonFormat,
    pythonJsonContext,
    notificationContext: result.ok ? notificationContext : undefined,
  })
  if (result.ok) {
    await onDiffReport?.(
      result.data.diff_scan.id,
      getDiffScanVerdict(result.data.diff_scan, strictBlocking),
    )
  }
}
