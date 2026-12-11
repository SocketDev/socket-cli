import { promises as fs } from 'node:fs'

import { addOverrides } from './add-overrides.mts'
import { applyOptimizationFiles } from './optimization-transaction.mts'
import { planLedgerUpdate, readOverrideLedger } from './override-ledger.mts'
import { CMD_NAME } from './shared.mts'
import { updateLockfile } from './update-lockfile.mts'
import { tracksPnpmOverrides } from './package-managers/pnpm/versions.mts'
import constants from '../../constants.mts'
import { logger } from '../../utils/logger.mts'
import { decodeBunLockfile } from '../../utils/package-environment.mts'
import { readPackageJson } from '../../utils/packages.mts'

import type { EnvDetails } from '../../utils/package-environment.mts'
import type { Spinner } from '../../utils/spinner.mts'

export type OptimizeConfig = {
  quiet?: boolean | undefined
  pin: boolean
  prod: boolean
}

export async function planOptimization(
  pkgEnvDetails: EnvDetails,
  { pin, prod }: OptimizeConfig,
  spinner?: Spinner,
) {
  const lock = {
    filename: pkgEnvDetails.lockPath,
    before: await fs.readFile(pkgEnvDetails.lockPath),
  }
  let lockSrc: string
  if (pkgEnvDetails.lockName === constants.BUN_LOCKB) {
    lockSrc = await decodeBunLockfile(
      lock.before,
      lock.filename,
      pkgEnvDetails.agentExecPath,
      pkgEnvDetails.pkgPath,
    )
    // The fallback decoder reads the file by path. Refuse a changed input.
    if (!(await fs.readFile(lock.filename)).equals(lock.before)) {
      throw new Error(`Changed since planning: ${lock.filename}`)
    }
  } else {
    lockSrc = lock.before.toString('utf8')
  }
  // Plan against a fresh editor so preview leaves the caller's environment intact.
  const editablePkgJson = await readPackageJson(pkgEnvDetails.pkgPath, {
    editable: true,
  })
  if (!editablePkgJson) {
    throw new Error(`Cannot read package.json in ${pkgEnvDetails.pkgPath}`)
  }
  const ledger = tracksPnpmOverrides(pkgEnvDetails)
    ? await readOverrideLedger(pkgEnvDetails.pkgPath)
    : undefined
  const { changes, files, originalOverrides, state } = await addOverrides(
    { ...pkgEnvDetails, editablePkgJson, lockSrc },
    pkgEnvDetails.pkgPath,
    {
      logger,
      ownership: ledger?.entries,
      pin,
      prod,
      spinner,
    },
  )
  files.sort((a, b) => a.filename.localeCompare(b.filename))
  changes.sort(
    (a, b) =>
      a.path.localeCompare(b.path) ||
      a.field.localeCompare(b.field) ||
      a.selector.localeCompare(b.selector),
  )
  const ledgerFile =
    ledger &&
    originalOverrides &&
    planLedgerUpdate(ledger, changes, originalOverrides)
  return { files, changes, ledgerFile, lock, state }
}

export type OptimizationPlan = Awaited<ReturnType<typeof planOptimization>>

export function getOptimizationSummary({ files, state }: OptimizationPlan) {
  return {
    addedCount: state.added.size,
    addedInWorkspaces: state.addedInWorkspaces.size,
    pkgJsonChanged: files.length > 0,
    updatedCount: state.updated.size,
    updatedInWorkspaces: state.updatedInWorkspaces.size,
  }
}

export async function applyOptimizationPlan(
  pkgEnvDetails: EnvDetails,
  plan: OptimizationPlan,
  quiet = false,
) {
  const { files, lock } = plan
  if (files.length || pkgEnvDetails.features.npmBuggyOverrides) {
    const result = await applyOptimizationFiles(files, {
      lock,
      afterInstall: plan.ledgerFile,
      install: () =>
        updateLockfile(pkgEnvDetails, {
          cmdName: CMD_NAME,
          logger: quiet ? undefined : logger,
          quiet,
          spinner: constants.spinner,
        }),
    })
    if (!result.ok) {
      return result
    }
  } else if (plan.ledgerFile) {
    // A removed or edited pin only needs its ownership record retired.
    const result = await applyOptimizationFiles([plan.ledgerFile])
    if (!result.ok) {
      return result
    }
  }
  return {
    ok: true as const,
    data: getOptimizationSummary(plan),
  }
}

export async function applyOptimization(
  pkgEnvDetails: EnvDetails,
  config: OptimizeConfig,
) {
  const { spinner } = constants
  spinner.start()
  try {
    return await applyOptimizationPlan(
      pkgEnvDetails,
      await planOptimization(pkgEnvDetails, config, spinner),
      config.quiet,
    )
  } finally {
    spinner.stop()
  }
}
