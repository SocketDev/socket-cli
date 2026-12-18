import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { cmdScanSetup } from '../../../../../src/commands/scan/cmd-scan-setup.mts'
import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

describe('socket scan setup', async () => {
  const { binCliPath } = constants

  cmdit(
    ['scan', 'setup', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Set scan defaults in socket.json

          Usage
            $ socket scan setup [options] [CWD=.]

          Options
            --default-on-read-error  Start with defaults if socket.json cannot be read. Saving can overwrite the file.
            --from-python       Create a new socket.json from a Python CLI TOML or JSON file.

          Run without flags for guided setup. To check an import before writing,
          use --from-python with --dry-run.

          Examples
            $ socket scan setup
            $ socket scan setup --from-python socketcli.toml ./proj"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket scan setup\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket scan setup`',
      )
    },
  )

  cmdit(
    [
      'scan',
      'setup',
      'fakeOrg',
      'scanidee',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket scan setup\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})

describe('importing Python scan defaults', () => {
  it('validates without writing on dry-run, then creates socket.json on import', async ({
    onTestFinished,
  }) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'socket-scan-setup-'))
    onTestFinished(() => rm(directory, { force: true, recursive: true }))
    const source = path.join(directory, 'legacy.toml')
    const target = path.join(directory, 'socket.json')
    const context = { parentName: 'socket scan' }
    await writeFile(source, 'repo = "demo"\nbranch = "main"')
    await cmdScanSetup.run(
      ['--from-python', source, directory, '--dry-run'],
      import.meta,
      context,
    )
    await expect(readFile(target, 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await cmdScanSetup.run(
      ['--from-python', source, directory],
      import.meta,
      context,
    )
    expect(JSON.parse(await readFile(target, 'utf8'))).toMatchObject({
      defaults: { scan: { create: { repo: 'demo', branch: 'main' } } },
    })
  })

  it('rejects multiple destinations before starting an import', async () => {
    await expect(
      cmdScanSetup.run(
        ['--from-python', 'legacy.toml', 'one', 'two'],
        import.meta,
        {
          parentName: 'socket scan',
        },
      ),
    ).rejects.toThrow('with at most one output directory')
  })
})
