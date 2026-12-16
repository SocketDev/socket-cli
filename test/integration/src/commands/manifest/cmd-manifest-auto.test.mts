import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

function makeCondaProject(socketJsonConda: Record<string, boolean | string>): {
  outside: string
  project: string
  root: string
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'socket-conda-'))
  const project = path.join(root, 'project')
  const outside = path.join(root, 'outside')
  fs.mkdirSync(project)
  fs.mkdirSync(outside)
  fs.writeFileSync(
    path.join(project, 'environment.yml'),
    'dependencies:\n  - pip:\n    - example-package==1.0\n',
  )
  fs.writeFileSync(
    path.join(project, 'socket.json'),
    JSON.stringify({
      version: 1,
      defaults: { manifest: { conda: socketJsonConda } },
    }),
  )
  return { outside, project, root }
}

describe('socket manifest auto', async () => {
  const { binCliPath } = constants

  it.each(['auto', 'conda'])(
    'leaves the existing requirements intact when manifest %s finds an invalid entry',
    async command => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'socket-conda-'))
      try {
        fs.writeFileSync(
          path.join(directory, 'environment.yml'),
          'dependencies:\n  - pip:\n    - demo\n    - unfinished>=\n',
        )
        const output = path.join(directory, 'requirements.txt')
        fs.writeFileSync(output, 'existing')
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, [
          'manifest',
          command,
          FLAG_CONFIG,
          '{}',
          directory,
        ])
        expect(code).toBe(1)
        expect(stderr + stdout).toContain('Invalid pip requirement at entry 2')
        expect(fs.readFileSync(output, 'utf8')).toBe('existing')
      } finally {
        fs.rmSync(directory, { force: true, recursive: true })
      }
    },
  )

  it.each(['auto', 'conda'])(
    'refuses linked output even when manifest %s allows pip options',
    async command => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'socket-conda-'))
      try {
        fs.writeFileSync(
          path.join(directory, 'environment.yml'),
          'dependencies:\n  - pip:\n    - --no-index\n',
        )
        const target = path.join(directory, 'target.txt')
        fs.writeFileSync(target, 'existing')
        fs.symlinkSync(target, path.join(directory, 'requirements.txt'), 'file')
        const { code, stderr, stdout } = await spawnSocketCli(
          binCliPath,
          ['manifest', command, FLAG_CONFIG, '{}', directory],
          { env: { SOCKET_CLI_ALLOW_PIP_OPTIONS: '1' } },
        )
        expect(code).toBe(1)
        expect(stderr + stdout).toContain('Expected a regular output file')
        expect(fs.readFileSync(target, 'utf8')).toBe('existing')
      } finally {
        fs.rmSync(directory, { force: true, recursive: true })
      }
    },
  )

  it.each(['auto', 'conda'])(
    'leaves a file outside the project unchanged when socket.json sets a parent outfile for manifest %s',
    async command => {
      const { outside, project, root } = makeCondaProject({
        outfile: '../outside/sentinel.txt',
      })
      try {
        const target = path.join(outside, 'sentinel.txt')
        fs.writeFileSync(target, 'existing')
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, [
          'manifest',
          command,
          FLAG_CONFIG,
          '{}',
          project,
        ])
        expect(code).toBe(1)
        expect(stderr + stdout).toContain('defaults.manifest.conda.outfile')
        expect(fs.readFileSync(target, 'utf8')).toBe('existing')
      } finally {
        fs.rmSync(root, { force: true, recursive: true })
      }
    },
  )

  it.each(['auto', 'conda'])(
    'creates no file outside the project when socket.json sets an absolute outfile for manifest %s',
    async command => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'socket-conda-'))
      const target = path.join(root, 'outside', 'created.txt')
      const { project, root: projectRoot } = makeCondaProject({
        outfile: target,
      })
      try {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, [
          'manifest',
          command,
          FLAG_CONFIG,
          '{}',
          project,
        ])
        expect(code).toBe(1)
        expect(stderr + stdout).toContain('defaults.manifest.conda.outfile')
        expect(fs.existsSync(target)).toBe(false)
      } finally {
        fs.rmSync(root, { force: true, recursive: true })
        fs.rmSync(projectRoot, { force: true, recursive: true })
      }
    },
  )

  it.each(['auto', 'conda'])(
    'refuses a socket.json infile outside the project for manifest %s',
    async command => {
      const { outside, project, root } = makeCondaProject({
        infile: '../outside/environment.yml',
      })
      try {
        fs.writeFileSync(
          path.join(outside, 'environment.yml'),
          'dependencies:\n  - pip:\n    - secret-package\n',
        )
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, [
          'manifest',
          command,
          FLAG_CONFIG,
          '{}',
          project,
        ])
        expect(code).toBe(1)
        const output = stderr + stdout
        expect(output).toContain('defaults.manifest.conda.infile')
        expect(output).toContain(
          command === 'conda'
            ? 'Pass a trusted path with --file'
            : 'Choose a path inside the project.',
        )
        expect(fs.existsSync(path.join(project, 'requirements.txt'))).toBe(
          false,
        )
      } finally {
        fs.rmSync(root, { force: true, recursive: true })
      }
    },
  )

  it('uses an explicit Conda file and output ahead of repo stream defaults', async () => {
    const { project, root } = makeCondaProject({ stdin: true, stdout: true })
    try {
      const input = path.join(project, 'environment.yml')
      const output = path.join(project, 'selected.txt')
      const result = await spawnSocketCli(binCliPath, [
        'manifest',
        'conda',
        FLAG_CONFIG,
        '{}',
        '--file',
        input,
        '-o',
        output,
        project,
      ])
      expect(result.code).toBe(0)
      expect(fs.readFileSync(output, 'utf8')).toBe('example-package==1.0')
    } finally {
      fs.rmSync(root, { force: true, recursive: true })
    }
  })

  it('still writes outside the project when --out is given on the command line', async () => {
    const { outside, project, root } = makeCondaProject({
      outfile: '../outside/sentinel.txt',
    })
    try {
      const { code } = await spawnSocketCli(binCliPath, [
        'manifest',
        'conda',
        FLAG_CONFIG,
        '{}',
        '--out',
        '../outside/requirements.txt',
        project,
      ])
      expect(code).toBe(0)
      expect(
        fs.readFileSync(path.join(outside, 'requirements.txt'), 'utf8'),
      ).toBe('example-package==1.0')
      expect(fs.existsSync(path.join(outside, 'sentinel.txt'))).toBe(false)
    } finally {
      fs.rmSync(root, { force: true, recursive: true })
    }
  })

  cmdit(
    ['manifest', 'auto', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Auto-detect build and attempt to generate manifest file

          Usage
            $ socket manifest auto [options] [CWD=.]

          Options
            --exclude-paths     Skip paths under --cwd. Use tests at the root or **/tests at any depth. Repeat or use commas. No ! patterns. Other projects may still use excluded JVM or .NET code.
            --verbose           Show debug logs for auto. Set up logs for each build tool separately.

          Find build tools and make manifests.
          Run socket manifest setup to skip languages.

          Examples

            $ socket manifest auto
            $ socket manifest auto ./project/foo"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest auto\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket manifest auto`',
      )
    },
  )

  cmdit(
    ['manifest', 'auto', FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":"fakeToken"}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket manifest auto\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})
