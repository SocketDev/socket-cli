import { describe, expect, it } from 'vitest'

import { rejectManifestOnlyFlags } from './reject-manifest-only-flags.mts'
import { meowOrExit } from '../../utils/meow-with-subcommands.mts'

// The flags as the scan commands' parser reads them: undeclared, so not
// coerced to booleans.
function parse(argv: string[]) {
  return meowOrExit({
    argv: [...argv, '--json', '.'],
    config: {
      commandName: 'create',
      description: '',
      flags: { json: { type: 'boolean', description: '' } },
      help: () => '',
    },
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
