import { EventEmitter } from 'node:events'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  convertCondaToRequirements,
  convertCondaToRequirementsFromInput,
} from '../../../../../src/commands/manifest/convert-conda-to-requirements.mts'
import { logger } from '../../../../../src/utils/logger.mts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('convert-conda-to-requirements', () => {
  it.each(['name: example', 'dependencies: [python, pip]'])(
    'returns empty requirements for %s',
    source => {
      expect(convertCondaToRequirementsFromInput(source)).toBe('')
    },
  )

  it('requires a list of pip entries when a pip subsection is supplied', () => {
    expect(() =>
      convertCondaToRequirementsFromInput('dependencies: [{pip: pandas}]'),
    ).toThrow('Expected a list of requirements')
  })

  it('should convert a simple example', () => {
    const output = convertCondaToRequirementsFromInput(`
name: myenv
channels:
  - defaults
dependencies:
  - python=3.8
  - pip
  - pip:
    - pandas
    - numpy==1.21.0
    - requests>=2.26.0
`)

    expect(output).toMatchInlineSnapshot(`
      "pandas
      numpy==1.21.0
      requests>=2.26.0"
    `)
  })

  it('should support arbitrary indent block', () => {
    const output = convertCondaToRequirementsFromInput(`
name: myenv
channels:
  - defaults
dependencies:
  - python=3.8
  - pip
  - pip:
            - pandas
            - numpy==1.21.0
            - requests>=2.26.0
`)

    expect(output).toMatchInlineSnapshot(`
      "pandas
      numpy==1.21.0
      requests>=2.26.0"
    `)
  })

  it('should support comment and empty lines inside pip block', () => {
    const output = convertCondaToRequirementsFromInput(`
name: myenv
channels:
  - defaults
dependencies:
  - python=3.8
  - pip
  - pip:
# Python package overrides

            - pandas
            - numpy==1.21.0
            - requests>=2.26.0
`)

    expect(output).toMatchInlineSnapshot(`
      "pandas
      numpy==1.21.0
      requests>=2.26.0"
    `)
  })

  it('stops at a same-level dependency and returns no requirements for an empty pip block', () => {
    expect(
      convertCondaToRequirementsFromInput(
        'dependencies:\n  - pip:\n    - requests\n  - flask\n',
      ),
    ).toBe('requests')
    expect(
      convertCondaToRequirementsFromInput(
        'dependencies:\n  - pip:\n  - flask\n',
      ),
    ).toBe('')
  })

  it('rejects inconsistent YAML indentation instead of emitting a partial list', () => {
    expect(() =>
      convertCondaToRequirementsFromInput(
        'dependencies:\n  - pip:\n    - requests\n   - flask\n',
      ),
    ).toThrow(/column/)
  })

  it('preserves named requirements, direct installs, and file references', () => {
    const entries = [
      'demo[extra]>=1,<2; python_version >= "3.10"',
      'demo===custom',
      'demo @ https://example.org/demo.whl',
      'git+https://example.org/demo.git#egg=demo',
      '-e ./demo',
      '-e demo[extra]',
      '--editable=git+https://example.org/demo.git#egg=demo',
    ]
    expect(
      convertCondaToRequirementsFromInput(
        JSON.stringify({ dependencies: [{ pip: entries }] }),
      ),
    ).toBe(entries.join('\n'))
  })

  it('requires opt-in for pip file includes, indexes, and hashes', () => {
    for (const entry of [
      '-r base.txt',
      '--constraint=constraints.txt',
      '-i https://example.org/simple',
      '-ihttps://example.org/simple',
      '--index-url https://example.org/simple',
      `demo==1 --hash=sha256:${'a'.repeat(64)}`,
    ]) {
      const input = JSON.stringify({ dependencies: [{ pip: [entry] }] })
      expect(() => convertCondaToRequirementsFromInput(input)).toThrow(
        'Invalid pip requirement',
      )
      expect(convertCondaToRequirementsFromInput(input, true)).toBe(entry)
    }
  })

  it.each([
    '--index-url invalid',
    '-i invalid',
    '-i',
    'demo --hash=sha256:abc',
    '--unknown',
    '-r base.txt extra',
  ])('rejects malformed or unsupported options even with opt-in: %s', entry => {
    const input = JSON.stringify({ dependencies: [{ pip: [entry] }] })
    expect(() => convertCondaToRequirementsFromInput(input, true)).toThrow(
      'Invalid pip requirement',
    )
  })

  it.each([
    'two words',
    'demo,',
    'demo#suffix',
    'demo>=',
    'demo\nother',
    { name: 'demo' },
  ])('rejects invalid pip entry %j with its position', entry => {
    expect(() =>
      convertCondaToRequirementsFromInput(
        JSON.stringify({ dependencies: [{ pip: ['requests', entry] }] }),
      ),
    ).toThrow('Invalid pip requirement at entry 2')
  })

  it('should convert an example with stuff after the pip block', () => {
    const output = convertCondaToRequirementsFromInput(`
channels:
- defaults
- conda-forge
- conda
- pytorch
- nvidia
- anaconda
- https://repo.continuum.io/pkgs/main
- conda-forge
- Gurobi
dependencies:
- python=3.9
- gurobi>=12.0.0
- ordered-set
- pygraphviz=1.9
- pydot=1.4.2
- pympler
- dill
- pytest
- pip:
  - aiohttp==3.8.4
  - requests==2.30.0
  - networkx==3.1
  - numpy==1.24.3
  - scipy==1.10.1
  - pandas==2.0.1
  - dotwiz==0.4.0
  - pydantic==2.7.1
  - pyyaml==6.0.1
  - psutil==5.9.0
  - memray==1.14.0
  - optuna>=4.1.0
name: py-optim
    `)

    expect(output).toMatchInlineSnapshot(`
      "aiohttp==3.8.4
      requests==2.30.0
      networkx==3.1
      numpy==1.24.3
      scipy==1.10.1
      pandas==2.0.1
      dotwiz==0.4.0
      pydantic==2.7.1
      pyyaml==6.0.1
      psutil==5.9.0
      memray==1.14.0
      optuna>=4.1.0"
    `)
  })

  it('should convert an more complex example', () => {
    const output = convertCondaToRequirementsFromInput(
      `
name: myenv                     # Environment name (optional but recommended)

channels:                       # Package sources/repositories
  - conda-forge                 # Higher priority channel
  - defaults                    # Lower priority channel

dependencies:                   # List of packages to install
  # Conda packages (direct dependencies)
  - python=3.9                  # Major.Minor version
  - pandas>=1.3.0               # Greater than or equal to version
  - numpy~=1.21.0               # Compatible release (same as >=1.21.0,<1.22.0)
  - scipy==1.7.0                # Exact version
  - matplotlib<3.5.0            # Less than version

  # Optional: specify build number
  - package=1.0.0=h123456_0     # package=version=build_string

  # Pip packages (installed via pip)
  - pip                         # Include pip itself
  - pip:                        # Packages to be installed via pip
    - tensorflow>=2.0.0
    - torch==1.9.0
    - transformers
    - -r requirements.txt       # Can include requirements.txt file
    - git+https://github.com/user/repo.git    # Install from git

  # Platform-specific dependencies
  - cudatoolkit=11.0            # Only for systems with NVIDIA GPU
`,
      true,
    )

    expect(output).toMatchInlineSnapshot(`
      "tensorflow>=2.0.0
      torch==1.9.0
      transformers
      -r requirements.txt       # Can include requirements.txt file
      git+https://github.com/user/repo.git    # Install from git"
    `)
  })
})

describe('Conda requirements input sources', () => {
  it('reports a missing manifest path with its resolved location', async () => {
    const { join } = await import('node:path')
    const { convertCondaToRequirements } = await import(
      '../../../../../src/commands/manifest/convert-conda-to-requirements.mts'
    )
    const projectPath = '/missing/project'

    await expect(
      convertCondaToRequirements('environment.yml', projectPath, false),
    ).resolves.toEqual({
      ok: false,
      message: 'Manifest Generation Failed',
      cause: `The file was not found at ${join(projectPath, 'environment.yml')}`,
    })
  })

  it('reports an empty Conda manifest file', async () => {
    const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { convertCondaToRequirements } = await import(
      '../../../../../src/commands/manifest/convert-conda-to-requirements.mts'
    )
    const directory = await mkdtemp(join(tmpdir(), 'socket-conda-empty-'))

    try {
      await writeFile(join(directory, 'environment.yml'), '')
      await expect(
        convertCondaToRequirements('environment.yml', directory, false),
      ).resolves.toMatchObject({
        ok: false,
        message: 'Manifest Generation Failed',
        cause: `File at ${join(directory, 'environment.yml')} is empty`,
      })
    } finally {
      await rm(directory, { force: true, recursive: true })
    }
  })

  it('normalizes terminal styling and surrounding whitespace from a manifest file', async () => {
    const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { convertCondaToRequirements } = await import(
      '../../../../../src/commands/manifest/convert-conda-to-requirements.mts'
    )
    const directory = await mkdtemp(join(tmpdir(), 'socket-conda-ansi-'))
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {})

    try {
      await writeFile(
        join(directory, 'environment.yml'),
        '\u001b[32m  dependencies:\n  - pip:\n    - requests==2.32.0  \u001b[0m\n',
      )
      await expect(
        convertCondaToRequirements('environment.yml', directory, true),
      ).resolves.toEqual({
        ok: true,
        data: {
          content:
            '\u001b[32m  dependencies:\n  - pip:\n    - requests==2.32.0  \u001b[0m\n',
          pip: 'requests==2.32.0',
        },
      })
      expect(info).toHaveBeenCalledWith(
        `[VERBOSE] target: ${join(directory, 'environment.yml')}`,
      )
    } finally {
      await rm(directory, { force: true, recursive: true })
    }
  })

  it('reads and cleans stdin data when the stream ends', async () => {
    const stdin = new EventEmitter()
    vi.stubGlobal('process', { stdin })
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
    const result = convertCondaToRequirements('-', '', true)
    stdin.emit(
      'data',
      '\u001b[32mdependencies:\u001b[0m\n  - pip:\n    - requests\n',
    )
    stdin.emit('end')

    await expect(result).resolves.toEqual({
      ok: true,
      data: {
        content: 'dependencies:\n  - pip:\n    - requests',
        pip: 'requests',
      },
    })
    expect(info).toHaveBeenCalledWith('[VERBOSE] reading input from stdin')
  })

  it('accepts stdin closed after data but rejects empty closes and read errors', async () => {
    const populated = new EventEmitter()
    vi.stubGlobal('process', { stdin: populated })
    const warning = vi.spyOn(logger, 'error').mockImplementation(() => {})
    const populatedResult = convertCondaToRequirements('-', '', true)
    populated.emit('data', 'dependencies:\n  - pip:\n    - requests\n')
    populated.emit('close')
    await expect(populatedResult).resolves.toMatchObject({
      ok: true,
      data: { pip: 'requests' },
    })
    expect(warning).toHaveBeenCalledWith(
      'warning: stdin closed explicitly with some data received',
    )

    const empty = new EventEmitter()
    vi.stubGlobal('process', { stdin: empty })
    const emptyResult = convertCondaToRequirements('-', '', true)
    empty.emit('close')
    await expect(emptyResult).rejects.toThrow('No data received from stdin')
    expect(warning).toHaveBeenCalledWith(
      'stdin closed explicitly without data received',
    )

    const endedEmpty = new EventEmitter()
    vi.stubGlobal('process', { stdin: endedEmpty })
    const endedEmptyResult = convertCondaToRequirements('-', '', false)
    endedEmpty.emit('end')
    await expect(endedEmptyResult).resolves.toMatchObject({
      ok: false,
      message: 'Manifest Generation Failed',
      cause: 'No data received from stdin',
    })

    const failed = new EventEmitter()
    vi.stubGlobal('process', { stdin: failed })
    const readError = new Error('stdin read failed')
    const failedResult = convertCondaToRequirements('-', '', true)
    failed.emit('error', readError)
    await expect(failedResult).rejects.toBe(readError)
    expect(warning).toHaveBeenCalledWith(
      'Unexpected error while reading from stdin:',
      readError,
    )
  })
})
