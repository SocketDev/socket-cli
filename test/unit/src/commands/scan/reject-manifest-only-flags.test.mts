import { describe, expect, it } from 'vitest'

import {
  MANIFEST_BUILD_TIMEOUT_KEY,
  buildTimeoutFlags,
} from '../../../../../src/commands/scan/reachability-flags.mts'
import {
  rejectManifestOnlyFlags,
  rejectScanOnlyFlags,
} from '../../../../../src/commands/scan/reject-manifest-only-flags.mts'
import { meowOrExit } from '../../../../../src/utils/meow-with-subcommands.mts'

import type { MeowFlags } from '../../../../../src/flags.mts'

const JSON_FLAG: MeowFlags = { json: { type: 'boolean', description: '' } }

// As the manifest command declares them. The scan commands do not, so their
// parser reads `--ignore-unresolved=false` as a string.
const MANIFEST_FLAGS: MeowFlags = {
  ...JSON_FLAG,
  ...buildTimeoutFlags(MANIFEST_BUILD_TIMEOUT_KEY),
  continueOnResolutionErrors: { type: 'boolean', description: '' },
  ignoreUnresolved: { type: 'boolean', description: '' },
  skipTooling: { type: 'boolean', description: '' },
}

// As `socket manifest gradle` and the other single-build commands declare them.
const DIRECT_MANIFEST_FLAGS: MeowFlags = {
  ...JSON_FLAG,
  ignoreUnresolved: { type: 'boolean', description: '' },
  skipTooling: { type: 'boolean', description: '' },
}

function parse(argv: string[], flags = JSON_FLAG) {
  return meowOrExit({
    argv: [...argv, '--json', '.'],
    config: { commandName: 'create', description: '', flags, help: () => '' },
    importMeta: import.meta,
    parentName: 'socket scan',
  }).flags
}

describe('rejectManifestOnlyFlags', () => {
  it('passes flags the scan commands take', () => {
    expect(() =>
      rejectManifestOnlyFlags(
        {
          dynamicSbomInference: true,
          dynamicSbomInferenceIgnoreUnresolved: true,
        },
        'socket scan create',
      ),
    ).not.toThrow()
  })

  it.for([
    {
      error:
        '`socket scan create` takes --dynamic-sbom-inference-ignore-unresolved, with --dynamic-sbom-inference, in place of --ignore-unresolved.',
      flags: { ignoreUnresolved: true },
      name: '--ignore-unresolved',
    },
    {
      error:
        '`socket scan create` takes --dynamic-sbom-inference-skip-tooling, with --dynamic-sbom-inference, in place of --skip-tooling.',
      flags: { skipTooling: true },
      name: '--skip-tooling',
    },
    {
      error:
        '`socket scan create` takes --dynamic-sbom-inference-build-timeout, with --dynamic-sbom-inference, in place of --build-timeout.',
      flags: { buildTimeout: 1800 },
      name: '--build-timeout',
    },
    {
      error:
        '`socket scan create` takes --dynamic-sbom-inference-continue-on-resolution-errors, with --dynamic-sbom-inference, in place of --continue-on-resolution-errors.',
      flags: { continueOnResolutionErrors: true },
      name: '--continue-on-resolution-errors',
    },
    {
      error:
        "`socket scan create` reads --verbose from each build's socket.json instead of taking it as a flag. Set it there, for example with `socket manifest setup --dynamic-sbom-inference`.",
      flags: { verbose: false },
      name: '--no-verbose',
    },
    {
      error:
        "`socket scan create` takes --dynamic-sbom-inference-ignore-unresolved, with --dynamic-sbom-inference, in place of --ignore-unresolved. `socket scan create` reads --exclude-configs and --include-configs from each build's socket.json instead of taking them as flags. Set them there, for example with `socket manifest setup --dynamic-sbom-inference`.",
      flags: {
        excludeConfigs: 'test*',
        ignoreUnresolved: true,
        includeConfigs: 'compile',
      },
      name: 'several flags',
    },
  ])('rejects $name', ({ error, flags }) => {
    expect(() => rejectManifestOnlyFlags(flags, 'socket scan create')).toThrow(
      error,
    )
  })

  it.for([
    {
      argv: ['--ignore-unresolved=true'],
      flag: '--dynamic-sbom-inference-ignore-unresolved',
      manifestFlag: '--ignore-unresolved',
    },
    {
      argv: ['--no-ignore-unresolved'],
      flag: '--no-dynamic-sbom-inference-ignore-unresolved',
      manifestFlag: '--ignore-unresolved',
    },
    {
      argv: ['--ignore-unresolved=false'],
      flag: '--no-dynamic-sbom-inference-ignore-unresolved',
      manifestFlag: '--ignore-unresolved',
    },
    {
      argv: ['--ignore-unresolved=FALSE'],
      flag: '--no-dynamic-sbom-inference-ignore-unresolved',
      manifestFlag: '--ignore-unresolved',
    },
    {
      argv: ['--no-skip-tooling'],
      flag: '--no-dynamic-sbom-inference-skip-tooling',
      manifestFlag: '--skip-tooling',
    },
    {
      argv: ['--no-continue-on-resolution-errors'],
      flag: '--no-dynamic-sbom-inference-continue-on-resolution-errors',
      manifestFlag: '--continue-on-resolution-errors',
    },
  ])('names the matching flag for $argv', ({ argv, flag, manifestFlag }) => {
    expect(() =>
      rejectManifestOnlyFlags(parse(argv), 'socket scan create'),
    ).toThrow(
      `takes ${flag}, with --dynamic-sbom-inference, in place of ${manifestFlag}.`,
    )
  })
})

describe('the removed --include-tooling flags', () => {
  it.for(
    [
      ['--include-tooling'],
      ['--no-include-tooling'],
      ['--dynamic-sbom-inference-include-tooling'],
    ].flatMap(argv => [
      {
        argv,
        reject: rejectManifestOnlyFlags,
        skipFlag: '--dynamic-sbom-inference-skip-tooling',
      },
      {
        argv,
        reject: (flags: Record<string, unknown>, command: string) =>
          rejectScanOnlyFlags(flags, command, MANIFEST_FLAGS),
        skipFlag: '--skip-tooling',
      },
    ]),
  )('rejects $argv, pointing at $skipFlag', ({ argv, reject, skipFlag }) => {
    expect(() => reject(parse(argv), 'socket scan create')).toThrow(
      `was removed: the build's own tooling is now resolved by default. Pass ${skipFlag} to leave it out.`,
    )
  })
})

describe('rejectScanOnlyFlags', () => {
  const command = 'socket manifest dynamic-sbom-inference'

  it('passes flags the manifest command takes', () => {
    expect(() =>
      rejectScanOnlyFlags(
        {
          buildTimeout: 0,
          continueOnResolutionErrors: true,
          ignoreUnresolved: true,
          skipTooling: true,
        },
        command,
        MANIFEST_FLAGS,
      ),
    ).not.toThrow()
  })

  it.for([
    {
      argv: ['--dynamic-sbom-inference-build-timeout=0'],
      error: `\`${command}\` takes --build-timeout in place of --dynamic-sbom-inference-build-timeout.`,
    },
    {
      argv: ['--dynamic-sbom-inference-build-timeout', '300'],
      error: `\`${command}\` takes --build-timeout in place of --dynamic-sbom-inference-build-timeout.`,
    },
    {
      argv: ['--no-dynamic-sbom-inference-continue-on-resolution-errors'],
      error: `\`${command}\` takes --no-continue-on-resolution-errors in place of --dynamic-sbom-inference-continue-on-resolution-errors.`,
    },
    {
      argv: ['--dynamic-sbom-inference-ignore-unresolved'],
      error: `\`${command}\` takes --ignore-unresolved in place of --dynamic-sbom-inference-ignore-unresolved.`,
    },
    {
      argv: ['--no-dynamic-sbom-inference-ignore-unresolved'],
      error: `\`${command}\` takes --no-ignore-unresolved in place of --dynamic-sbom-inference-ignore-unresolved.`,
    },
    {
      argv: ['--dynamic-sbom-inference-skip-tooling'],
      error: `\`${command}\` takes --skip-tooling in place of --dynamic-sbom-inference-skip-tooling.`,
    },
    {
      argv: ['--dynamic-sbom-inference-ignore-unresolved=false'],
      error: `\`${command}\` takes --no-ignore-unresolved in place of --dynamic-sbom-inference-ignore-unresolved.`,
    },
  ])('rejects $argv', ({ argv, error }) => {
    expect(() =>
      rejectScanOnlyFlags(parse(argv, MANIFEST_FLAGS), command, MANIFEST_FLAGS),
    ).toThrow(error)
  })

  describe('on a command declaring only some of the flags', () => {
    const gradle = 'socket manifest gradle'

    it.for([
      {
        argv: ['--dynamic-sbom-inference-ignore-unresolved', 'subproject'],
        error: `\`${gradle}\` takes --ignore-unresolved in place of --dynamic-sbom-inference-ignore-unresolved.`,
      },
      {
        argv: ['--dynamic-sbom-inference-skip-tooling', 'subproject'],
        error: `\`${gradle}\` takes --skip-tooling in place of --dynamic-sbom-inference-skip-tooling.`,
      },
    ])('rejects $argv before it takes the directory', ({ argv, error }) => {
      expect(() =>
        rejectScanOnlyFlags(
          parse(argv, DIRECT_MANIFEST_FLAGS),
          gradle,
          DIRECT_MANIFEST_FLAGS,
        ),
      ).toThrow(error)
    })

    it('leaves alone the spelling of a flag it does not declare', () => {
      expect(() =>
        rejectScanOnlyFlags(
          parse(
            ['--dynamic-sbom-inference-build-timeout=0'],
            DIRECT_MANIFEST_FLAGS,
          ),
          gradle,
          DIRECT_MANIFEST_FLAGS,
        ),
      ).not.toThrow()
    })
  })
})
