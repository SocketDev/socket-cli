import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
  FLAG_SILENT,
  NPM,
} from '../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../test/utils.mts'
import { spawn } from '../../utils/spawn.mts'
import type { SpawnResult } from '../../utils/spawn.mts'
import { awaitNpmSpawn } from './cmd-npm.mts'

describe('awaitNpmSpawn', () => {
  it('preserves JSON output from a nonzero child exit and waits for telemetry', async () => {
    const json = '{"error":{"code":"E404"}}'
    const spawnPromise = spawn(process.execPath, [
      '-e',
      `process.stdout.write(${JSON.stringify(json)}); process.exit(1)`,
    ])
    const capturedStdout = spawnPromise.catch(error => error.stdout)
    let telemetryFinished = false

    const outcome = await awaitNpmSpawn(spawnPromise, 1, async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
      telemetryFinished = true
    })

    expect(outcome).toMatchObject({ code: 1, signal: null })
    expect(await capturedStdout).toBe(json)
    expect(telemetryFinished).toBe(true)
  })

  it('preserves a child signal outcome', async () => {
    const spawnPromise = spawn(process.execPath, [
      '-e',
      `process.kill(process.pid, 'SIGTERM')`,
    ])

    await expect(
      awaitNpmSpawn(spawnPromise, 1, async () => {}),
    ).resolves.toMatchObject(
      process.platform === 'win32'
        ? { code: 1, signal: null }
        : { code: null, signal: 'SIGTERM' },
    )
  })

  it('propagates launch failures', async () => {
    const spawnPromise = spawn(
      join(tmpdir(), `socket-missing-${process.pid}`),
      [],
    )

    await expect(
      awaitNpmSpawn(spawnPromise, 1, async () => {}),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('propagates ENOENT when Windows reports exit code 1', async () => {
    const launchError = Object.assign(new Error('spawn npm ENOENT'), {
      code: 'ENOENT',
    })
    const spawnPromise = Promise.reject(launchError) as SpawnResult
    Object.assign(spawnPromise, {
      process: { exitCode: 1, signalCode: null },
      stdin: null,
    })

    await expect(awaitNpmSpawn(spawnPromise, 1, async () => {})).rejects.toBe(
      launchError,
    )
  })
})

describe('socket npm', async () => {
  const { binCliPath } = constants

  cmdit(
    [NPM, FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Wraps npm with Socket security scanning

          Usage
            $ socket npm ...

          API Token Requirements
            - Quota: 100 units
            - Permissions: packages:list

          Note: Everything after "npm" is passed to the npm command.
                Only the \`--dry-run\` and \`--help\` flags are caught here.

          Use \`socket wrapper on\` to alias this command as \`npm\`.

          Examples
            $ socket npm
            $ socket npm install -g cowsay
            $ socket npm exec cowsay"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket npm\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain('`socket npm`')
    },
  )

  cmdit(
    [NPM, FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":"fakeToken"}'],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket npm\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )

  cmdit(
    [
      'npm',
      'exec',
      FLAG_SILENT,
      'cowsay@^1.6.0',
      'hello',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should handle npm exec with version',
    async cmd => {
      const { code } = await spawnSocketCli(binCliPath, cmd)
      expect(code, 'dry-run exec should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'npm',
      'exec',
      'cowsay@^1.6.0',
      'hello',
      FLAG_DRY_RUN,
      '-c',
      '{"apiToken":"fakeToken","issueRules":{"malware":true}}',
    ],
    'should handle npm exec with -c flag and issueRules for malware',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot('"[DryRun]: Bailing now"')
      expect(code, 'dry-run exec with -c should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'npm',
      'exec',
      'cowsay@^1.6.0',
      'hello',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken","issueRules":{"malware":true}}',
    ],
    'should handle npm exec with --config flag and issueRules for malware',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot('"[DryRun]: Bailing now"')
      expect(code, 'dry-run exec with --config should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'npm',
      'exec',
      'cowsay@^1.6.0',
      'hello',
      FLAG_DRY_RUN,
      '-c',
      '{"apiToken":"fakeToken","issueRules":{"malware":true,"gptMalware":true}}',
    ],
    'should handle npm exec with -c flag and multiple issueRules (malware and gptMalware)',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot('"[DryRun]: Bailing now"')
      expect(
        code,
        'dry-run exec with multiple issueRules should exit with code 0',
      ).toBe(0)
    },
  )

  cmdit(
    [
      'npm',
      'exec',
      'cowsay@^1.6.0',
      'hello',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken","issueRules":{"malware":true,"gptMalware":true}}',
    ],
    'should handle npm exec with --config flag and multiple issueRules (malware and gptMalware)',
    async cmd => {
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot('"[DryRun]: Bailing now"')
      expect(
        code,
        'dry-run exec with --config and multiple issueRules should exit with code 0',
      ).toBe(0)
    },
  )
})
