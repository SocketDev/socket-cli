import constants from '../../constants.mts'
import {
  firewallInstallHelp,
  isMissingFirewall,
} from '../../sea/firewall-tools.mts'
import { runAgentInstall } from '../../utils/agent.mts'
import { cmdPrefixMessage } from '../../utils/cmd.mts'
import { debugDir, debugFn } from '../../utils/debug.mts'
import { getErrorMessage } from '../../utils/errors.mts'
import { isSpawnError } from '../../utils/spawn.mts'
import { Spinner } from '../../utils/spinner.mts'

import type { CResult } from '../../types.mts'
import type { Logger } from '../../utils/logger.mts'
import type { EnvDetails } from '../../utils/package-environment.mts'

const { NPM_BUGGY_OVERRIDES_PATCHED_VERSION } = constants

export type UpdateLockfileOptions = {
  quiet?: boolean | undefined
  cmdName?: string | undefined
  logger?: Logger | undefined
  spinner?: Spinner | undefined
}

export async function updateLockfile(
  pkgEnvDetails: EnvDetails,
  options: UpdateLockfileOptions,
): Promise<CResult<unknown>> {
  const {
    cmdName = '',
    logger,
    spinner,
  } = {
    __proto__: null,
    ...options,
  } as UpdateLockfileOptions

  const wasSpinning = !!spinner?.isSpinning

  spinner?.start(`Updating ${pkgEnvDetails.lockName}...`)

  try {
    await runAgentInstall(pkgEnvDetails, {
      spinner,
      stdio: options.quiet ? 'pipe' : 'inherit',
    })

    if (pkgEnvDetails.features.npmBuggyOverrides) {
      spinner?.stop()
      logger?.log(
        `💡 Re-run ${cmdName ? `${cmdName} ` : ''}whenever ${pkgEnvDetails.lockName} changes.\n   This can be skipped for ${pkgEnvDetails.agent} >=${NPM_BUGGY_OVERRIDES_PATCHED_VERSION}.`,
      )
    }
  } catch (e) {
    debugFn('error', 'Lockfile update failed')
    debugDir('error', e)

    const detail = isMissingFirewall(e)
      ? firewallInstallHelp
      : options.quiet &&
        ((isSpawnError(e) &&
          (String(e.stderr).trim() || String(e.stdout).trim())) ||
          getErrorMessage(e))
    const message = `${pkgEnvDetails.agent} install failed to update ${pkgEnvDetails.lockName}`
    return {
      ok: false,
      message: 'Update failed',
      cause: cmdPrefixMessage(
        cmdName,
        detail ? `${message}\n${detail}` : message,
      ),
    }
  } finally {
    spinner?.stop()
    if (wasSpinning) {
      spinner.start()
    }
  }

  return { ok: true, data: undefined }
}
