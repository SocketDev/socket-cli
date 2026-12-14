import { promises as fs, constants as fsConstants } from 'node:fs'
import path from 'node:path'

import constants from '../../constants.mts'
import { resolveBuildToolBin } from './scripts/build-tool.mts'
import { isSea } from '../../sea/runtime.mts'
import { errorMessage } from '../../utils/errors.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { replaceFileAtomically, safeReadFile } from '../../utils/fs.mts'
import { logger } from '../../utils/logger.mts'
import { checkSocketJsonPathInside } from '../../utils/socket-json-paths.mts'
import { spawn } from '../../utils/spawn.mts'

import type { ManifestPathSource } from '../../utils/socket-json-paths.mts'

// Walk up from a pom path to find a `target` directory ancestor and return
// its parent (the project root). Returns undefined if no `target` ancestor
// is found, which means we cannot safely lift the file out of the ignored
// build dir.
function findProjectRootAboveTarget(pomPath: string): string | undefined {
  let dir = path.dirname(pomPath)
  const { root } = path.parse(dir)
  while (dir !== root) {
    if (path.basename(dir) === 'target') {
      return path.dirname(dir)
    }
    dir = path.dirname(dir)
  }
  return undefined
}

export async function convertSbtToMaven({
  auto = false,
  bin,
  cwd,
  out,
  outSource = 'cli',
  sbtOpts,
  verbose,
}: {
  bin: string
  cwd: string
  out: string
  outSource?: ManifestPathSource | undefined
  auto?: boolean | undefined
  sbtOpts: string[]
  verbose: boolean
}): Promise<boolean> {
  // TODO: Implement json/md.

  const validateOutput = (resolved: string): boolean => {
    if (outSource === 'cli') {
      return true
    }
    const checked = checkSocketJsonPathInside({
      cwd,
      flag: auto ? undefined : '--pom --out',
      resolved,
      setting:
        outSource === 'socket.json'
          ? 'defaults.manifest.sbt.outfile'
          : undefined,
      value: out,
    })
    if (checked.ok) {
      return true
    }
    process.exitCode = 1
    logger.fail(failMsgWithBadge(checked.message, checked.cause))
    return false
  }
  if (out !== '-' && !validateOutput(path.resolve(cwd, out))) {
    return false
  }

  let selectedBin: string
  try {
    selectedBin = resolveBuildToolBin('sbt', cwd, bin, isSea())
  } catch (error) {
    process.exitCode = 1
    logger.fail(error instanceof Error ? error.message : String(error))
    return false
  }

  const { spinner } = constants

  logger.group('sbt2maven:')
  logger.info(`- executing: \`${selectedBin}\``)
  logger.info(`- src dir: \`${cwd}\``)
  logger.groupEnd()

  try {
    spinner.start(
      `Converting sbt to maven from \`${selectedBin}\` on \`${cwd}\`...`,
    )

    // Run sbt with the init script we provide which should yield zero or more
    // pom files. We have to figure out where to store those pom files such that
    // we can upload them and predict them through the GitHub API. We could do a
    // .socket folder. We could do a socket.pom.gz with all the poms, although
    // I'd prefer something plain-text if it is to be committed.
    const output = await spawn(selectedBin, ['makePom', ...sbtOpts], { cwd })

    spinner.stop()

    if (verbose) {
      logger.group('[VERBOSE] sbt stdout:')
      logger.log(output)
      logger.groupEnd()
    }
    if (output.stderr) {
      process.exitCode = 1
      logger.fail('There were errors while running sbt')
      // (In verbose mode, stderr was printed above, no need to repeat it)
      if (!verbose) {
        logger.group('[VERBOSE] stderr:')
        logger.error(output.stderr)
        logger.groupEnd()
      }
      return false
    }
    const poms = Array.from(
      output.stdout.matchAll(/Wrote ([^\r\n]+\.pom)(?:\r?\n|$)/g),
      match => match[1]!,
    )
    if (!poms.length) {
      process.exitCode = 1
      logger.fail(
        'There were no errors from sbt but it seems to not have generated any poms either',
      )
      return false
    }
    // Move the pom file to ...? initial cwd? loc will be an absolute path, or dump to stdout
    // TODO: What do we do with multiple output files? Do we want to dump them to stdout? Raw or with separators or ?
    // TODO: Maybe we can add an option to target a specific file to dump to stdout.
    if (out === '-' && poms.length === 1) {
      const pomPath = poms[0]!
      const contents = await safeReadFile(pomPath)
      if (contents === undefined) {
        process.exitCode = 1
        logger.fail(`Could not read generated POM at ${pomPath}`)
        return false
      }
      logger.log('Result:\n```')
      logger.log(contents)
      logger.log('```')
      logger.success(`OK`)
    } else if (out === '-') {
      process.exitCode = 1
      logger.error('')
      logger.fail(
        'Requested output target was stdout but there are multiple generated files',
      )
      logger.error('')
      poms.forEach(fn => logger.info('-', fn))
      if (poms.length > 10) {
        logger.error('')
        logger.fail(
          'Requested output target was stdout but there are multiple generated files',
        )
      }
      logger.error('')
      logger.info('Exiting now...')
      return false
    } else {
      // sbt writes poms inside each project's `target/` directory, which is
      // typically gitignored. Copy them out to a sibling of `target/` so
      // downstream SBOM/scan steps see them.
      const outputs: Array<{ pomPath: string; destPath: string }> = []
      const outBasename = path.basename(out) || 'pom.xml'
      for (const pomPath of poms) {
        let destPath: string
        if (poms.length === 1 && out !== outBasename) {
          // Honor the full `--out` path verbatim when exactly one pom was
          // produced and the user (or default) supplied a path, not just a
          // bare filename.
          destPath = path.resolve(cwd, out)
        } else {
          const projectRoot = findProjectRootAboveTarget(pomPath)
          if (!projectRoot) {
            logger.warn(
              `Could not locate \`target/\` ancestor for \`${pomPath}\`, leaving in place`,
            )
            continue
          }
          destPath = path.join(projectRoot, outBasename)
        }
        if (!validateOutput(destPath)) {
          return false
        }
        outputs.push({ pomPath, destPath })
      }

      const copied: string[] = []
      for (const { destPath, pomPath } of outputs) {
        const parent = path.dirname(destPath)
        if (!validateOutput(destPath)) {
          return false
        }
        try {
          // eslint-disable-next-line no-await-in-loop
          await fs.mkdir(parent, { recursive: true })
          if (!validateOutput(destPath)) {
            return false
          }
          if (outSource === 'cli') {
            // eslint-disable-next-line no-await-in-loop
            await fs.copyFile(pomPath, destPath)
          } else {
            // eslint-disable-next-line no-await-in-loop
            await replaceFileAtomically(destPath, staged =>
              fs.copyFile(pomPath, staged, fsConstants.COPYFILE_EXCL),
            )
          }
          copied.push(destPath)
        } catch (e) {
          logger.warn(
            `Failed to copy \`${pomPath}\` to \`${destPath}\`: ${errorMessage(e)}`,
          )
        }
      }
      if (copied.length !== poms.length) {
        process.exitCode = 1
        logger.fail(`Copied ${copied.length} of ${poms.length} generated POMs`)
        return false
      }
      logger.success(
        `Generated ${copied.length} pom file${copied.length === 1 ? '' : 's'}`,
      )
      logger.log('Reported exports:')
      for (const fn of copied) {
        logger.log('-', fn)
      }
      return true
    }
    return true
  } catch (e) {
    process.exitCode = 1
    spinner.stop()
    logger.fail(
      'There was an unexpected error while running this' +
        (verbose ? '' : ' (use --verbose for details)'),
    )
    if (verbose) {
      logger.group('[VERBOSE] error:')
      logger.log(e)
      logger.groupEnd()
    }
    return false
  }
}
