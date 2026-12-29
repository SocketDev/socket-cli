import open from 'open'
import terminalLink from 'terminal-link'

import {
  type PythonDiffJsonContext,
  createPythonDiffJsonFailure,
} from './python-diff-json.mts'
import { reportLink, reportUrl } from './report-url.mts'
import constants from '../../constants.mts'
import { setCiExitCode } from '../../utils/ci-exit-code.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { confirm } from '../../utils/prompts.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'
import { type CiReportFiles, writeCiScanFailure } from '../ci/report-files.mts'

import type { CResult, OutputKind } from '../../types.mts'
import type { Spinner } from '../../utils/spinner.mts'
import type { FullScanResult } from '@socketsecurity/sdk'

export type ReachabilityFallback = {
  cause?: string | undefined
  message: string
}

export type CreateNewScanOptions = {
  reportFiles?: CiReportFiles | undefined
  fullScanArtifacts?: boolean | undefined
  failureKind?: 'api' | 'infrastructure' | 'usage' | undefined
  interactive?: boolean | undefined
  outputKind?: OutputKind | undefined
  pythonJsonFormat?: boolean | undefined
  pythonJsonContext?: PythonDiffJsonContext | undefined
  // Set when --reach-fallback-to-regular-scan downgraded the run, so machine
  // consumers can tell a degraded scan from a full one.
  reachabilityFallback?: ReachabilityFallback | undefined
  spinner?: Spinner | undefined
}

export async function outputCreateNewScan(
  result: CResult<FullScanResult['data']>,
  options?: CreateNewScanOptions | undefined,
) {
  const {
    failureKind = 'infrastructure',
    interactive = false,
    outputKind = 'text',
    pythonJsonContext,
    pythonJsonFormat = false,
    reachabilityFallback,
    spinner = constants.spinner,
  } = { __proto__: null, ...options } as CreateNewScanOptions

  if (!result.ok) {
    setCiExitCode(failureKind, result.code ?? 1)
    await writeCiScanFailure(
      options?.reportFiles,
      result,
      options?.fullScanArtifacts,
      pythonJsonContext,
    )
  }

  const wasSpinning = !!spinner?.isSpinning

  spinner?.stop()

  if (outputKind === 'json') {
    if (pythonJsonFormat) {
      const error = result.ok
        ? createPythonDiffJsonFailure(
            'Scan comparison could not be completed',
            'The full scan did not return a usable scan ID.',
            pythonJsonContext,
          )
        : createPythonDiffJsonFailure(
            result.message,
            result.cause,
            pythonJsonContext,
          )
      logger.log(`${JSON.stringify(error, null, 2)}\n`)
      if (wasSpinning) {
        spinner.start()
      }
      return
    }

    const payload: CResult<FullScanResult['data']> & {
      reachabilityFallback?: ReachabilityFallback | undefined
    } = reachabilityFallback ? { ...result, reachabilityFallback } : result
    logger.log(serializeResultJson(payload))
    if (wasSpinning) {
      spinner.start()
    }
    return
  }

  if (!result.ok) {
    logger.fail(failMsgWithBadge(result.message, result.cause))
    if (wasSpinning) {
      spinner.start()
    }
    return
  }

  if (!result.data.id) {
    logger.fail('Did not receive a scan ID from the API.')
    setCiExitCode('api')
    if (outputKind === 'text') {
      if (wasSpinning) {
        spinner.start()
      }
      return
    }
  }

  const htmlReportUrl = reportUrl(result.data.html_report_url)
  if (outputKind === 'markdown') {
    logger.log('# Create New Scan')
    logger.log('')
    if (reachabilityFallback) {
      logger.log(
        `Reachability analysis failed (${reachabilityFallback.message}); this Scan holds regular SCA results only.`,
      )
      logger.log('')
    }
    if (result.data.id) {
      logger.log(
        `A ${reportLink('new Scan', htmlReportUrl)} was created with ID: ${result.data.id}`,
      )
      logger.log('')
    } else {
      logger.log(
        `The server did not return a Scan ID while trying to create a new Scan. This could be an indication something went wrong.`,
      )
    }
    logger.log('')
    if (wasSpinning) {
      spinner.start()
    }
    return
  }

  logger.log('')
  logger.success('Scan completed successfully!')

  if (htmlReportUrl) {
    logger.log(`View report at: ${terminalLink(htmlReportUrl, htmlReportUrl)}`)
  } else {
    logger.log('No report available.')
  }

  if (
    htmlReportUrl &&
    interactive &&
    (await confirm(
      {
        message: 'Would you like to open it in your browser?',
        default: false,
      },
      { spinner },
    ))
  ) {
    await open(htmlReportUrl)
  }

  if (wasSpinning) {
    spinner.start()
  }
}
