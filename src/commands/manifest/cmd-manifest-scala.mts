import path from 'node:path'

import { rejectRootIncludeToolingOptOut } from './build-root-config.mts'
import { convertSbtToMaven } from './convert_sbt_to_maven.mts'
import { excludePathsFlag, skipToolingFlag } from './manifest-flags.mts'
import { parseBuildToolOpts } from './parse-build-tool-opts.mts'
import { runManifestFacts } from './run-manifest-facts.mts'
import constants, { SOCKET_JSON } from '../../constants.mts'
import { commonFlags } from '../../flags.mts'
import { checkCommandInput } from '../../utils/check-input.mts'
import { cmdFlagValueToArray } from '../../utils/cmd.mts'
import { debugFn } from '../../utils/debug.mts'
import { envAsBoolean } from '../../utils/env.mts'
import { getOutputKind } from '../../utils/get-output-kind.mts'
import { logger } from '../../utils/logger.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'
import { getFlagListOutput } from '../../utils/output-formatting.mts'
import { readOrDefaultSocketJson } from '../../utils/socket-json.mts'
import { assertValidExcludePaths } from '../scan/exclude-paths.mts'
import { rejectScanOnlyFlags } from '../scan/reject-manifest-only-flags.mts'

import type {
  CliCommandConfig,
  CliCommandContext,
} from '../../utils/meow-with-subcommands.mts'
import type { ManifestPathSource } from '../../utils/socket-json-paths.mts'

const config: CliCommandConfig = {
  commandName: 'scala',
  description:
    '[beta] Build Scala facts from build.sbt or use --pom for pom.xml',
  hidden: false,
  flags: {
    ...commonFlags,
    bin: {
      type: 'string',
      description: 'Location of sbt binary to use',
    },
    facts: {
      type: 'boolean',
      description:
        'Write the resolved graph to sbt.socket.facts.json (default).',
    },
    pom: {
      type: 'boolean',
      description: 'Write pom.xml files instead of sbt facts.',
    },
    includeConfigs: {
      type: 'string',
      description:
        'Facts only. Match sbt configs by case-sensitive glob. Default: compile,optional,provided,runtime,test.',
    },
    excludeConfigs: {
      type: 'string',
      description:
        'Facts only. Skip sbt configs by comma-separated glob after --include-configs.',
    },
    ...excludePathsFlag,
    ignoreUnresolved: {
      type: 'boolean',
      description:
        'Facts only. Warn and omit unresolved dependencies instead of failing.',
    },
    skipTooling: skipToolingFlag({
      scope: 'When generating facts',
    }),
    out: {
      type: 'string',
      shortFlag: 'o',
      description:
        'With --pom, set the POM path. Short form: -o. Facts go in the project root.',
    },
    stdout: {
      type: 'boolean',
      description: 'With --pom, print pom.xml instead of writing to --out.',
    },
    sbtOpts: {
      type: 'string',
      description: 'Additional options to pass on to sbt, as per `sbt --help`',
    },
    verbose: {
      type: 'boolean',
      description: 'Print debug messages',
    },
  },
  help: (command, config) => `
    Usage
      $ ${command} [options] [CWD=.]

    Options
      ${getFlagListOutput(config.flags)}

    Save sbt dependencies in sbt.socket.facts.json (beta).
    Read metadata only. Missing dependencies stop the build unless you
    use --ignore-unresolved. Use --bin to pick sbt.
    With --pom, sbt makePom writes one target per run. Use --out to
    avoid replacing pom.xml at the project root. The POM may omit
    excludeAll(), dependencyOverrides, force() and relativePath.
    For Gradle builds, use socket manifest gradle.

    Examples

      $ ${command}
      $ ${command} --pom .
      $ ${command} ./proj --pom --out=scan-pom.xml
  `,
}

export const cmdManifestScala = {
  description: config.description,
  hidden: config.hidden,
  run,
}

async function run(
  argv: string[] | readonly string[],
  importMeta: ImportMeta,
  { parentName }: CliCommandContext,
): Promise<void> {
  const cli = meowOrExit(
    {
      argv,
      config,
      importMeta,
      parentName,
    },
    {
      checkFlags: flags =>
        rejectScanOnlyFlags(
          flags,
          `${parentName} ${config.commandName}`,
          config.flags,
        ),
    },
  )

  const { json = false, markdown = false } = cli.flags

  const dryRun = !!cli.flags['dryRun']

  let [cwd = '.'] = cli.input
  // Note: path.resolve vs .join:
  // If given path is absolute then cwd should not affect it.
  cwd = path.resolve(process.cwd(), cwd)

  // TODO: Implement json/md further.
  const outputKind = getOutputKind(json, markdown)

  const sockJson = readOrDefaultSocketJson(cwd)

  debugFn(
    'inspect',
    `override: ${SOCKET_JSON} sbt`,
    sockJson?.defaults?.manifest?.sbt,
  )

  let {
    bin,
    excludeConfigs,
    facts,
    ignoreUnresolved,
    includeConfigs,
    out,
    sbtOpts,
    skipTooling,
    stdout,
    verbose,
  } = cli.flags

  // Set defaults for any flag/arg that is not given. Check socket.json first.
  if (!bin) {
    if (sockJson.defaults?.manifest?.sbt?.bin) {
      bin = sockJson.defaults?.manifest?.sbt?.bin
      logger.info(`Using default --bin from ${SOCKET_JSON}:`, bin)
    } else {
      bin = 'sbt'
    }
  }
  if (facts === undefined) {
    if (sockJson.defaults?.manifest?.sbt?.facts !== undefined) {
      facts = sockJson.defaults?.manifest?.sbt?.facts
      logger.info(`Using default --facts from ${SOCKET_JSON}:`, facts)
    } else {
      // Socket facts generation is the default; pass --pom to generate poms.
      facts = true
    }
  }
  // --pom opts into legacy pom.xml generation. It overrides the facts default
  // (and the socket.json default) but conflicts with an explicit --facts.
  if (cli.flags['pom']) {
    if (cli.flags['facts'] !== undefined) {
      logger.warn(
        'The `--facts` and `--pom` options are mutually exclusive; generating Socket facts.',
      )
    } else {
      facts = false
    }
  }
  if (includeConfigs === undefined) {
    if (sockJson.defaults?.manifest?.sbt?.includeConfigs) {
      includeConfigs = sockJson.defaults.manifest.sbt.includeConfigs
      logger.info(
        `Using default --include-configs from ${SOCKET_JSON}:`,
        includeConfigs,
      )
    } else {
      includeConfigs = ''
    }
  }
  if (excludeConfigs === undefined) {
    if (sockJson.defaults?.manifest?.sbt?.excludeConfigs) {
      excludeConfigs = sockJson.defaults.manifest.sbt.excludeConfigs
      logger.info(
        `Using default --exclude-configs from ${SOCKET_JSON}:`,
        excludeConfigs,
      )
    } else {
      excludeConfigs = ''
    }
  }
  if (ignoreUnresolved === undefined) {
    if (sockJson.defaults?.manifest?.sbt?.ignoreUnresolved !== undefined) {
      ignoreUnresolved = envAsBoolean(
        sockJson.defaults?.manifest?.sbt?.ignoreUnresolved,
      )
      logger.info(
        `Using default --ignore-unresolved from ${SOCKET_JSON}:`,
        ignoreUnresolved,
      )
    } else {
      ignoreUnresolved = false
    }
  }
  if (skipTooling === undefined) {
    if (sockJson.defaults?.manifest?.sbt?.skipTooling !== undefined) {
      skipTooling = envAsBoolean(sockJson.defaults.manifest.sbt.skipTooling)
      logger.info(
        `Using default --skip-tooling from ${SOCKET_JSON}:`,
        skipTooling,
      )
    } else {
      skipTooling = false
    }
  }
  if (
    stdout === undefined &&
    !out &&
    sockJson.defaults?.manifest?.sbt?.stdout !== undefined
  ) {
    stdout = sockJson.defaults?.manifest?.sbt?.stdout
    logger.info(`Using default --stdout from ${SOCKET_JSON}:`, stdout)
  }
  let outSource: ManifestPathSource = out ? 'cli' : 'default'
  if (stdout) {
    out = '-'
  } else if (!out) {
    const configuredOut = sockJson.defaults?.manifest?.sbt?.outfile
    if (typeof configuredOut === 'string' && configuredOut) {
      out = configuredOut
      outSource = 'socket.json'
      logger.info(`Using default --out from ${SOCKET_JSON}:`, out)
    } else {
      out = './pom.xml'
    }
  }
  if (!sbtOpts) {
    if (sockJson.defaults?.manifest?.sbt?.sbtOpts) {
      sbtOpts = sockJson.defaults?.manifest?.sbt?.sbtOpts
      logger.info(`Using default --sbt-opts from ${SOCKET_JSON}:`, sbtOpts)
    } else {
      sbtOpts = ''
    }
  }
  if (
    verbose === undefined &&
    sockJson.defaults?.manifest?.sbt?.verbose !== undefined
  ) {
    verbose = envAsBoolean(sockJson.defaults?.manifest?.sbt?.verbose)
    logger.info(`Using default --verbose from ${SOCKET_JSON}:`, verbose)
  } else if (verbose === undefined) {
    verbose = false
  }

  // `--include-configs`, `--exclude-configs`, `--ignore-unresolved` and
  // `--skip-tooling` only affect facts generation; the pom path
  // (`sbt makePom`) has no equivalent knobs. Warn rather than silently ignore
  // an explicitly-passed flag.
  // (socket.json defaults don't trip this — only a flag actually present on the
  // command line does.)
  if (
    !facts &&
    (cli.flags['includeConfigs'] !== undefined ||
      cli.flags['excludeConfigs'] !== undefined ||
      cli.flags['ignoreUnresolved'] !== undefined ||
      cli.flags['skipTooling'] !== undefined)
  ) {
    logger.warn(
      'The `--include-configs`, `--exclude-configs`, `--ignore-unresolved`, and `--skip-tooling` options only apply when generating Socket facts (not with `--pom`); ignoring them.',
    )
  }

  if (verbose) {
    logger.group('- ', parentName, config.commandName, ':')
    logger.group('- flags:', cli.flags)
    logger.groupEnd()
    logger.log('- input:', cli.input)
    logger.groupEnd()
  }

  // TODO: We're not sure it's feasible to parse source file from stdin. We could
  //       try, store contents in a file in some folder, target that folder... what
  //       would the file name be?

  // --out / --stdout only affect the pom path. Socket facts are always written
  // to the project root as `sbt.socket.facts.json` so that `socket scan create`
  // picks them up, so reject these flags in facts mode rather than silently
  // ignoring an explicitly-passed output location.
  const wasValidInput = checkCommandInput(
    outputKind,
    {
      nook: true,
      test: cli.input.length <= 1,
      message: 'Can only accept one DIR (make sure to escape spaces!)',
      fail: 'received ' + cli.input.length,
    },
    {
      nook: true,
      test: !(
        facts &&
        (cli.flags['out'] !== undefined || cli.flags['stdout'] !== undefined)
      ),
      message:
        'The `--out` and `--stdout` options only apply with `--pom`; Socket facts are always written to the project root as `sbt.socket.facts.json`',
      fail: 'remove --out/--stdout, or pass --pom',
    },
  )
  if (!wasValidInput) {
    return
  }

  const javaHome = sockJson.defaults?.manifest?.sbt?.javaHome ?? undefined

  if (verbose) {
    logger.group()
    logger.log('- target:', cwd)
    logger.log('- sbt bin:', bin)
    logger.log('- out:', out)
    logger.log('- java home:', javaHome || '(inherited)')
    logger.groupEnd()
  }

  if (dryRun) {
    logger.log(constants.DRY_RUN_BAILING_NOW)
    return
  }

  const parsedSbtOpts = parseBuildToolOpts(String(sbtOpts || ''))

  const excludePaths = cmdFlagValueToArray(cli.flags['excludePaths'])
  assertValidExcludePaths(excludePaths)

  if (facts) {
    rejectRootIncludeToolingOptOut(sockJson, 'sbt', cli.flags['skipTooling'])
    await runManifestFacts({
      bin: String(bin),
      buildOpts: parsedSbtOpts,
      cwd,
      ecosystem: 'sbt',
      excludeConfigs: String(excludeConfigs || ''),
      excludePaths,
      ignoreUnresolved: Boolean(ignoreUnresolved),
      includeConfigs: String(includeConfigs || ''),
      javaHome,
      skipTooling: Boolean(skipTooling),
      verbose: Boolean(verbose),
    })
    return
  }

  await convertSbtToMaven({
    bin: String(bin),
    cwd,
    out: String(out),
    outSource,
    sbtOpts: parsedSbtOpts,
    verbose: Boolean(verbose),
  })
}
