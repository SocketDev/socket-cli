import { resolveBazelManifestSettings } from './bazel/bazel-socket-json-trust.mts'
import { extractBazelToMaven } from './bazel/extract_bazel_to_maven.mts'
import { rejectRootIncludeToolingOptOut } from './build-root-config.mts'
import { convertDotnetToFacts } from './convert-dotnet-to-facts.mts'
import { convertGradleToMaven } from './convert_gradle_to_maven.mts'
import { convertSbtToMaven } from './convert_sbt_to_maven.mts'
import {
  resolveEcosystemConfig,
  socketFactsRunOptions,
} from './generate-recursive-manifests.mts'
import { handleManifestConda } from './handle-manifest-conda.mts'
import { AUTO_MANIFEST_HINTS, runManifestFacts } from './run-manifest-facts.mts'
import {
  ENVIRONMENT_YML,
  REQUIREMENTS_TXT,
  SOCKET_JSON,
} from '../../constants.mts'
import { envAsBoolean } from '../../utils/env.mts'
import { InputError } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import { readOrDefaultSocketJson } from '../../utils/socket-json.mts'

import type { GeneratableManifests } from './detect-manifest-actions.mts'
import type { EcosystemBuildConfig } from './generate-recursive-manifests.mts'
import type {
  BuildOptionHints,
  CommandHints,
  RunManifestFactsOutcome,
  SocketFactsContext,
} from './run-manifest-facts.mts'
import type { BuildTool } from './scripts/build-tool.mts'
import type { OutputKind } from '../../types.mts'
import type { SocketJson } from '../../utils/socket-json.mts'

export type GenerateAutoManifestResult = {
  generatedFiles: string[]
}

function autoManifestError(ecosystem: string): Error {
  return new Error(
    `Auto-manifest generation failed for the ${ecosystem} project; aborting (see the errors above).`,
  )
}

// A failed generator aborts --auto-manifest: a partial SBOM silently
// under-reports dependencies. Facts generators return null on failure; the
// others only change the exit code.
function abortFactsRunIfFailed(
  ecosystem: string,
  outcome: RunManifestFactsOutcome,
): void {
  if (outcome === null) {
    throw autoManifestError(ecosystem)
  }
}

function abortManifestRunIfFailed(
  ecosystem: string,
  beforeExitCode: string | number | undefined,
): void {
  if (process.exitCode && process.exitCode !== beforeExitCode) {
    throw autoManifestError(ecosystem)
  }
}

export async function generateAutoManifest({
  context,
  cwd,
  detected,
  excludeBase = cwd,
  excludePaths,
  hints: commandHints,
  outputKind,
  sockJson = readOrDefaultSocketJson(cwd),
  verbose,
}: {
  context?: SocketFactsContext | undefined
  detected: GeneratableManifests
  cwd: string
  // Scan-root-relative `--exclude-paths`: skip excluded subprojects.
  excludeBase?: string | undefined
  excludePaths?: string[] | undefined
  // A failure message must name an option the invoking command accepts.
  hints: CommandHints
  outputKind: OutputKind
  sockJson?: SocketJson | undefined
  verbose: boolean
}): Promise<GenerateAutoManifestResult> {
  const generatedFiles: string[] = []
  const hints: BuildOptionHints = { ...AUTO_MANIFEST_HINTS, ...commandHints }

  const bazelConfig = sockJson.defaults?.manifest?.bazel
  const bazelSettings =
    detected.bazel && !bazelConfig?.disabled
      ? resolveBazelManifestSettings({
          cli: {
            bazel: undefined,
            bazelFlags: undefined,
            bazelOutputBase: undefined,
            bazelRc: undefined,
            out: undefined,
          },
          cwd,
          defaultOut: cwd,
          socketJson: sockJson,
          trustSocketJson: false,
        })
      : undefined
  if (bazelSettings && !bazelSettings.ok) {
    throw new InputError(
      [
        bazelSettings.message,
        'Remove the Bazel settings from socket.json to use auto-manifest defaults, or generate the manifest separately with socket manifest bazel --trust-socket-json for a trusted project.',
      ].join('\n'),
    )
  }

  if (verbose) {
    logger.info(`Using this ${SOCKET_JSON} for defaults:`, sockJson)
  }

  const configOf = (tool: BuildTool) =>
    resolveEcosystemConfig(tool, cwd, sockJson)

  const generateFacts = async (
    tool: BuildTool,
    config: EcosystemBuildConfig,
  ) => {
    rejectRootIncludeToolingOptOut(sockJson, tool)
    const outcome = await runManifestFacts(
      socketFactsRunOptions(tool, { dir: cwd }, config, {
        context,
        excludeBase,
        excludePaths,
        hints,
      }),
    )
    abortFactsRunIfFailed(tool, outcome)
  }

  if (!sockJson?.defaults?.manifest?.sbt?.disabled && detected.sbt) {
    const config = configOf('sbt')
    // Socket facts is the default; opt into pom generation with
    // `defaults.manifest.sbt.facts: false` in socket.json.
    if (sockJson.defaults?.manifest?.sbt?.facts !== false) {
      logger.log('Detected a Scala sbt build, generating Socket facts...')
      await generateFacts('sbt', config)
    } else {
      logger.log('Detected a Scala sbt build, generating pom files with sbt...')
      const configuredOut = sockJson.defaults?.manifest?.sbt?.outfile
      const out = typeof configuredOut === 'string' && configuredOut
      const ok = await convertSbtToMaven({
        auto: true,
        bin: config.bin,
        cwd,
        out: out || './pom.xml',
        outSource: out ? 'socket.json' : 'default',
        sbtOpts: config.buildOpts,
        verbose: config.verbose,
      })
      if (!ok) {
        throw autoManifestError('sbt')
      }
    }
  }

  if (!sockJson?.defaults?.manifest?.gradle?.disabled && detected.gradle) {
    const config = configOf('gradle')
    // Socket facts is the default; opt into pom generation with
    // `defaults.manifest.gradle.facts: false` in socket.json.
    if (sockJson.defaults?.manifest?.gradle?.facts !== false) {
      logger.log(
        'Detected a gradle build (Gradle, Kotlin, Scala), generating Socket facts...',
      )
      await generateFacts('gradle', config)
    } else {
      logger.log(
        'Detected a gradle build (Gradle, Kotlin, Scala), running default gradle generator...',
      )
      const beforeExitCode = process.exitCode
      await convertGradleToMaven({
        bin: config.bin,
        cwd,
        gradleOpts: config.buildOpts,
        verbose: config.verbose,
      })
      abortManifestRunIfFailed('gradle', beforeExitCode)
    }
  }

  if (!sockJson?.defaults?.manifest?.maven?.disabled && detected.maven) {
    logger.log('Detected a Maven pom.xml build, generating Socket facts...')
    // Maven resolves relative arguments such as `--file` and `--settings`
    // from where it starts, so it starts here with mavenOpts as written.
    await generateFacts('maven', configOf('maven'))
  }

  if (!sockJson?.defaults?.manifest?.dotnet?.disabled && detected.dotnet) {
    logger.log(
      'Detected a .NET solution or project, generating Socket facts...',
    )
    rejectRootIncludeToolingOptOut(sockJson, 'dotnet')
    const outcome = await convertDotnetToFacts({
      config: configOf('dotnet'),
      context,
      cwd,
      excludeBase,
      excludePaths,
      hints,
    })
    abortFactsRunIfFailed('dotnet', outcome)
  }

  if (!sockJson?.defaults?.manifest?.conda?.disabled && detected.conda) {
    const condaConfig = sockJson.defaults?.manifest?.conda
    const infile = typeof condaConfig?.infile === 'string' && condaConfig.infile
    const outfile =
      typeof condaConfig?.outfile === 'string' && condaConfig.outfile
    const condaFile = infile || detected.condaFile || ENVIRONMENT_YML
    logger.log(`Detected ${condaFile}, running default Conda generator...`)
    const ok = await handleManifestConda({
      auto: true,
      cwd,
      filename: condaFile,
      filenameSource: infile ? 'socket.json' : 'default',
      outputKind,
      out: outfile || REQUIREMENTS_TXT,
      outSource: outfile ? 'socket.json' : 'default',
      verbose: envAsBoolean(condaConfig?.verbose),
    })
    if (!ok) {
      throw autoManifestError('conda')
    }
  }

  if (bazelSettings?.ok) {
    const { data: settings } = bazelSettings
    logger.log(
      'Detected a Bazel workspace, extracting Maven dependencies via bazel query...',
    )
    const mavenResult = await extractBazelToMaven({
      bazelFlags: settings.bazelFlags,
      bazelOutputBase: settings.bazelOutputBase,
      bazelRc: settings.bazelRc,
      bin: settings.bazel,
      cwd,
      out: settings.out,
      outLayout: 'flat',
      outSource: settings.socketJsonDefaults.some(item => item.flag === '--out')
        ? 'socket.json'
        : 'default',
      verbose: envAsBoolean(bazelConfig?.verbose) || verbose,
    })

    // Only a hard failure (zero manifests, ecosystem present) aborts the
    // wider scan. A partial run still produced manifests worth uploading; an
    // absent ecosystem is tolerated here (it's only an error when EVERY
    // ecosystem is absent, which the caller decides).
    if (mavenResult.status === 'hardFailure') {
      throw new Error(
        'Bazel auto-manifest generation failed for ecosystem(s): maven',
      )
    }
    if (mavenResult.status === 'complete' || mavenResult.status === 'partial') {
      generatedFiles.push(...mavenResult.manifestPaths)
      if (mavenResult.status === 'partial') {
        // Hybrid handling: still upload the partial SBOM, but be loud AND
        // leave a machine-readable trail. The extractor writes a completeness
        // summary (complete=false + per-hub/workspace breakdown) into the
        // manifest dir; that summary is the structured signal a downstream
        // consumer reads to know this upload is known-incomplete.
        const incomplete = mavenResult.workspaceOutcomes
          .flatMap(w =>
            w.load === 'failed'
              ? [`${w.relPath || '.'} (workspace load failed)`]
              : w.hubs
                  .filter(
                    h => h.state === 'failed' || h.state === 'indeterminate',
                  )
                  .map(h => `${w.relPath || '.'}@${h.hub} (${h.state})`),
          )
          .join(', ')
        logger.warn(
          `WARNING: Bazel Maven manifest generation was PARTIAL (${mavenResult.manifestPaths.length} manifest(s) written); the uploaded SBOM is known-incomplete and may under-report dependencies. Incomplete: ${incomplete || 'see completeness summary'}. Uploading what was generated.`,
        )
      }
    } else {
      logger.info('No supported Bazel Maven ecosystem detected.')
    }
  }

  return { generatedFiles }
}
