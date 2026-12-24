import {
  applyOptimization,
  getOptimizationSummary,
  planOptimization,
} from './apply-optimization.mts'
import { outputOptimizeResult } from './output-optimize-result.mts'
import { listOverrideInventory } from './override-ledger.mts'
import { pruneOverrides } from './prune-overrides.mts'
import { optimizeNative } from './sea/optimize.mts'
import { CMD_NAME } from './shared.mts'
import { isSeaBuild } from '../../build-target.mts'
import constants from '../../constants.mts'
import { cmdPrefixMessage } from '../../utils/cmd.mts'
import { debugDir, debugFn } from '../../utils/debug.mts'
import { getErrorMessageOr } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import { detectAndValidatePackageEnvironment } from '../../utils/package-environment.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'

import type { OutputKind } from '../../types.mts'

const { VLT } = constants

export async function handleOptimize({
  cwd,
  dryRun,
  listOverrides,
  outputKind,
  pin,
  prod,
  prune,
}: {
  cwd: string
  dryRun: boolean
  listOverrides?: boolean
  prune?: boolean
  outputKind: OutputKind
  pin: boolean
  prod: boolean
}) {
  debugFn('notice', `Starting optimization for ${cwd}`)
  debugDir('inspect', { cwd, outputKind, pin, prod })

  const pkgEnvCResult = await detectAndValidatePackageEnvironment(cwd, {
    cmdName: CMD_NAME,
    logger,
    prod,
  })
  if (!pkgEnvCResult.ok) {
    process.exitCode = pkgEnvCResult.code ?? 1
    debugFn('warn', 'Package environment validation failed')
    debugDir('inspect', { pkgEnvCResult })
    await outputOptimizeResult(pkgEnvCResult, outputKind)
    return
  }

  const pkgEnvDetails = pkgEnvCResult.data
  if (!pkgEnvDetails) {
    process.exitCode = 1
    debugFn('warn', 'No package environment details found')
    await outputOptimizeResult(
      {
        ok: false,
        message: 'No package found.',
        cause: `No valid package environment found for project path: ${cwd}`,
      },
      outputKind,
    )
    return
  }

  debugFn(
    'notice',
    `Detected package manager: ${pkgEnvDetails.agent} v${pkgEnvDetails.agentVersion}`,
  )
  debugDir('inspect', { pkgEnvDetails })

  if (prune) {
    if (listOverrides || pin || prod) {
      await outputOptimizeResult(
        {
          ok: false,
          message: 'Use --prune on its own or with --dry-run.',
        },
        outputKind,
      )
      return
    }
    try {
      const overrides = await pruneOverrides(pkgEnvDetails, dryRun)
      if (outputKind === 'json') {
        logger.log(serializeResultJson({ ok: true, data: { overrides } }))
      } else if (!overrides.length) {
        logger.log('No pnpm workspace overrides.')
      } else {
        for (const row of overrides) {
          logger.log(`${row.selector}: ${row.status}. ${row.reason}`)
        }
      }
    } catch (error) {
      await outputOptimizeResult(
        {
          ok: false,
          message: 'Cannot prune pnpm overrides',
          cause: getErrorMessageOr(error, 'Could not verify the workspace.'),
        },
        outputKind,
      )
    }
    return
  }
  if (listOverrides) {
    try {
      const overrides = await listOverrideInventory(pkgEnvDetails)
      if (outputKind === 'json') {
        logger.log(serializeResultJson({ ok: true, data: { overrides } }))
      } else if (overrides.length === 0) {
        logger.log('No pnpm workspace overrides.')
      } else {
        for (const row of overrides) {
          logger.log(
            `${row.selector} = ${row.value} (${row.owner}): ${row.reason}`,
          )
        }
      }
    } catch (error) {
      await outputOptimizeResult(
        {
          ok: false,
          message: 'Cannot list pnpm overrides',
          cause: getErrorMessageOr(
            error,
            'Could not read the workspace graph.',
          ),
        },
        outputKind,
      )
    }
    return
  }

  const { agent, agentVersion } = pkgEnvDetails
  if (agent === VLT) {
    process.exitCode = 1
    debugFn('warn', `${agent} does not support overrides`)
    await outputOptimizeResult(
      {
        ok: false,
        message: 'Unsupported',
        cause: cmdPrefixMessage(
          CMD_NAME,
          `${agent} v${agentVersion} does not support overrides.`,
        ),
      },
      outputKind,
    )
    return
  }

  if (!dryRun && outputKind !== 'json') {
    logger.info(`Optimizing packages for ${agent} v${agentVersion}.\n`)
  }

  const config = { pin, prod, quiet: outputKind === 'json' }
  // Select outside the try block so Rolldown can drop the native code from npm.
  const native = isSeaBuild() ? optimizeNative : undefined
  let result
  try {
    if (native) {
      result = await native(pkgEnvDetails, prod, dryRun)
    } else if (dryRun) {
      const plan = await planOptimization(pkgEnvDetails, config)
      result = {
        ok: true as const,
        data: { ...getOptimizationSummary(plan), changes: plan.changes },
      }
    } else {
      result = await applyOptimization(pkgEnvDetails, config)
    }
  } catch (error) {
    result = {
      ok: false as const,
      message: 'Could not plan dependency changes',
      cause: getErrorMessageOr(error, 'Could not read the project.'),
    }
  }
  debugDir('inspect', { result })
  await outputOptimizeResult(result, outputKind)
}
