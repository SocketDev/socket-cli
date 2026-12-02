import { describe, expect, it } from 'vitest'

import { rejectManifestOnlyFlags } from './reject-manifest-only-flags.mts'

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
})
