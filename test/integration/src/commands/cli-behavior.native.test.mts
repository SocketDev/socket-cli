import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import cmdShim from 'cmd-shim'
import { describe, expect, it } from 'vitest'

import { terminalSnapshotPaths } from '../../../../scripts/paths/terminal-tests.mts'
import {
  captureFlow,
  createNativeTerminalFixture,
} from '../../../../scripts/test/native/harness.mts'
import {
  captureCheckpoint,
  createRecording,
  expectTerminalAnimation,
} from '../../../../scripts/test/termless/animation.mts'
import { openTuiTerminalEnv } from '../../../lib/termless/opentui-env.mts'

const binary = process.env['SOCKET_CLI_NATIVE_TEST_BINARY']
const optimizeCommandTimeoutMs = 10_000

describe('native CLI behavior', () => {
  it.each(['--no-header', '--header=no', '--header=none'])(
    'prints full help without a header for %s',
    flag => {
      const result = spawnSync(binary!, ['--help-text', flag], {
        encoding: 'utf8',
        env: {
          ...process.env,
          SOCKET_CLI_CONFIG: '{}',
          NO_UPDATE_NOTIFIER: '1',
        },
      })
      expect(result.status).toBe(0)
      expect(result.stderr.trim()).toBe('')
      expect(result.stdout).toContain('Environment variables')
      expect(result.stdout).toContain('--help-text')
      expect(result.stdout).not.toContain('--help-full')
      expect(result.stdout).not.toContain('--no-banner')
      expect(result.stdout).not.toContain('--compact-header')
    },
  )

  it(
    'lists pnpm overrides with --list and rejects the v1 flag before writing',
    async ({ onTestFinished }) => {
      const cwd = await mkdtemp(path.join(os.tmpdir(), 'socket-native-list-'))
      onTestFinished(() => rm(cwd, { recursive: true, force: true }))
      // Keep the native test independent of the host's pnpm and its cache.
      const script = path.join(cwd, 'pnpm.cjs')
      await writeFile(
        script,
        `#!/usr/bin/env node
switch (process.argv[2]) {
  case '--version': console.log('12.0.0'); break
  case 'list': console.log('[]'); break
  default: process.exitCode = 1
}
`,
      )
      await cmdShim(script, path.join(cwd, 'pnpm'))
      await writeFile(path.join(cwd, 'package.json'), '{"name":"app"}')
      await writeFile(
        path.join(cwd, 'pnpm-lock.yaml'),
        "lockfileVersion: '9.0'\n",
      )
      const workspace = path.join(cwd, 'pnpm-workspace.yaml')
      const original = 'overrides:\n  gopd: 1.0.0\n'
      await writeFile(workspace, original)
      const run = (flag: string) =>
        spawnSync(binary!, ['optimize', flag, '--json'], {
          cwd,
          encoding: 'utf8',
          timeout: optimizeCommandTimeoutMs,
          env: {
            ...process.env,
            PATH: cwd + path.delimiter + process.env['PATH'],
            SOCKET_CLI_CONFIG: '{}',
            NO_UPDATE_NOTIFIER: '1',
          },
        })
      const legacy = run('--list-overrides')
      expect(legacy.status, legacy.stderr).toBe(1)
      expect(legacy.stderr).toContain('Use --list instead of --list-overrides.')
      const current = run('--list')
      expect(current.status, current.stderr || current.stdout).toBe(0)
      expect(JSON.parse(current.stdout).data.overrides).toContainEqual(
        expect.objectContaining({ selector: 'gopd', owner: 'untracked' }),
      )
      expect(await readFile(workspace, 'utf8')).toBe(original)
      expect(await readdir(cwd)).not.toContain('.socket-optimize.json')
    },
    // Two CLI calls plus time for fixture I/O.
    2 * optimizeCommandTimeoutMs + 5_000,
  )

  it(
    'uses the built-in archive for npm and leaves the requested version alone',
    async () => {
      const cwd = await mkdtemp(
        path.join(os.tmpdir(), 'socket-native-optimize-'),
      )
      try {
        const manifest = JSON.stringify({
          name: 'app',
          version: '1.0.0',
          dependencies: { hasown: '2.0.2' },
        })
        const filename = path.join(cwd, 'package.json')
        const lock = path.join(cwd, 'package-lock.json')
        await writeFile(filename, manifest)
        await writeFile(
          lock,
          JSON.stringify({
            lockfileVersion: 3,
            packages: {
              '': JSON.parse(manifest),
              'node_modules/hasown': {
                version: '2.0.2',
                resolved:
                  'https://registry.npmjs.org/hasown/-/hasown-2.0.2.tgz',
              },
            },
          }),
        )
        const optimize = (...args: string[]) => {
          const result = spawnSync(binary!, ['optimize', '--json', ...args], {
            cwd,
            encoding: 'utf8',
            timeout: optimizeCommandTimeoutMs,
            env: {
              ...process.env,
              SOCKET_CLI_CONFIG: '{}',
              NO_UPDATE_NOTIFIER: '1',
            },
          })
          expect(result.status, result.stderr || result.stdout).toBe(0)
          return JSON.parse(result.stdout).data
        }
        expect(optimize('--dry-run').addedCount).toBe(1)
        expect(await readdir(cwd)).not.toContain('.socket')
        expect(optimize().addedCount).toBe(1)
        const entry = JSON.parse(await readFile(lock, 'utf8')).packages[
          'node_modules/hasown'
        ]
        const dir = '.socket/vendor/optimize'
        const archives = await readdir(path.join(cwd, dir))
        expect(archives).toHaveLength(1)
        expect(entry.resolved).toBe(`file:${dir}/${archives[0]}`)
        const bytes = await readFile(path.join(cwd, dir, archives[0]!))
        expect(entry.integrity).toBe(
          `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
        )
        expect(await readFile(filename, 'utf8')).toBe(manifest)
        expect(optimize('--dry-run').changes).toEqual([])
      } finally {
        await rm(cwd, { recursive: true, force: true })
      }
    },
    // Three CLI calls plus time for fixture I/O.
    3 * optimizeCommandTimeoutMs + 5_000,
  )

  it('forwards package manager arguments and exit codes through sfw', async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'socket-firewall-'))
    try {
      const script = path.join(cwd, 'fixture.cjs')
      await writeFile(
        script,
        '#!/usr/bin/env node\nif (process.argv[3] === "signal-fixture") process.kill(process.pid, "SIGTERM")\nif (process.argv[3] === "wait-for-parent") { console.log("ready"); setInterval(() => {}, 1000) } else console.log(JSON.stringify(process.argv.slice(2)))\nprocess.exitCode = 37\n',
      )
      await cmdShim(script, path.join(cwd, 'sfw'))
      const env = {
        ...process.env,
        PATH: cwd + path.delimiter + process.env['PATH'],
        SOCKET_CLI_CONFIG: '{}',
      }
      for (const manager of [
        'npm',
        'npx',
        'pnpm',
        'yarn',
        'pip',
        'uv',
        'cargo',
        'go',
        'gem',
        'bundle',
        'bundler',
        'nuget',
      ]) {
        const args = [
          'run',
          'a b',
          '--',
          '--config',
          'package-manager-value',
          'one & two',
          'a|b',
          '"quoted"',
          '%PATH%',
          '',
          '--help',
          '--json',
        ]
        const result = spawnSync(binary!, [manager, '--no-header', ...args], {
          cwd,
          env,
          encoding: 'utf8',
          timeout: 10_000,
        })
        if (manager === 'go' && process.platform !== 'linux') {
          expect(result.status).not.toBe(0)
          expect(result.stderr).toContain('Go Wrapper Mode requires Linux')
          continue
        }
        expect(result.status, result.stderr).toBe(37)
        expect(JSON.parse(result.stdout)).toEqual([manager, ...args])
      }
      const cargo = spawnSync(
        binary!,
        ['cargo', '--no-header', '--config', 'net.offline=true', 'build'],
        { cwd, env, encoding: 'utf8' },
      )
      expect(cargo.status).toBe(37)
      expect(JSON.parse(cargo.stdout)).toEqual([
        'cargo',
        '--config',
        'net.offline=true',
        'build',
      ])
      if (process.platform !== 'win32') {
        const interrupted = spawnSync(
          binary!,
          ['pip', '--no-header', 'signal-fixture'],
          { cwd, env },
        )
        expect(interrupted.status).toBe(143)
        const parent = spawn(
          binary!,
          ['pip', '--no-header', 'wait-for-parent'],
          { cwd, env, timeout: 8000 },
        )
        let ready = false
        parent.stdout.on('data', chunk => {
          if (String(chunk).includes('ready')) {
            ready = true
            parent.kill('SIGINT')
          }
        })
        expect((await once(parent, 'close'))[0]).toBe(130)
        expect(ready).toBe(true)
      }
      const dryRun = spawnSync(binary!, ['npm', '--dry-run', 'ci'], {
        cwd,
        env,
        encoding: 'utf8',
      })
      expect(dryRun.status, dryRun.stderr).toBe(0)
      expect(dryRun.stdout).toContain('[DryRun] sfw npm ci')
      for (const manager of ['mvn', 'gradle', 'poetry']) {
        for (const flags of [[], ['--dry-run']]) {
          const result = spawnSync(binary!, [manager, ...flags, 'install'], {
            cwd,
            env,
            encoding: 'utf8',
          })
          expect(result.status).toBe(1)
          expect(result.stderr).toContain(
            `Socket Firewall cannot wrap ${manager} on`,
          )
          expect(result.stdout).not.toContain('[DryRun]')
        }
      }
      // Give the built-in Free edition a local npm, with no sfw on PATH.
      const bin = path.join(cwd, 'bin')
      await cmdShim(script, path.join(bin, 'npm'))
      const free = spawnSync(
        binary!,
        ['npm', '--no-header', '--', '--version'],
        {
          cwd,
          env: {
            ...env,
            SOCKET_API_TOKEN: '',
            SOCKET_API_KEY: '',
            PATH: [
              bin,
              path.dirname(process.execPath),
              ...(process.platform === 'win32' ? [] : ['/usr/bin', '/bin']),
            ].join(path.delimiter),
          },
          encoding: 'utf8',
        },
      )
      expect(free.stdout, free.stderr).toContain('--version')
      expect(free.status).toBe(37)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }, 60_000)

  it('reads an explicit config value', async () => {
    await captureFlow({
      flow: 'config-get',
      checkpointName: 'output',
      args: ['config', 'get', 'defaultOrg'],
      expectedText: 'native-fixture',
      exitCode: 0,
      env: { SOCKET_CLI_CONFIG: '{"defaultOrg":"native-fixture"}' },
    })
  }, 30_000)

  it('lists an explicit config without persisting it', async () => {
    await captureFlow({
      flow: 'config-list',
      checkpointName: 'output',
      args: ['config', 'list'],
      expectedText: 'native-fixture',
      exitCode: 0,
      rows: 30,
      env: { SOCKET_CLI_CONFIG: '{"defaultOrg":"native-fixture"}' },
    })
  }, 30_000)

  it('rejects an unknown config key', async () => {
    await captureFlow({
      flow: 'config-invalid-key',
      checkpointName: 'output',
      args: ['config', 'get', 'invalid-native-key'],
      expectedText: 'invalid config key',
      exitCode: 2,
    })
  }, 30_000)

  it('shows a missing socket.json error in an isolated directory', async () => {
    await captureFlow({
      flow: 'json-missing',
      checkpointName: 'output',
      args: ['json'],
      expectedText: 'Not found:',
      exitCode: 1,
    })
  }, 30_000)

  it('prints a seeded socket.json fixture', async () => {
    await captureFlow({
      flow: 'json-seeded',
      checkpointName: 'output',
      args: ['json'],
      expectedText: '"projectIgnorePaths"',
      exitCode: 0,
      prepare: async ({ cwd }) => {
        await writeFile(
          `${cwd}/socket.json`,
          '{"version":1,"projectIgnorePaths":["fixture/**"]}\n',
        )
      },
    })
  }, 30_000)

  it('validates wrapper mode before applying the dry-run guard', async () => {
    await captureFlow({
      flow: 'wrapper-on-dry-run',
      checkpointName: 'output',
      args: ['wrapper', 'on', '--dry-run'],
      expectedText: '[DryRun]',
      exitCode: 0,
    })
  }, 30_000)

  it('captures the manifest setup menu and cancellation', async () => {
    const fixture = await createNativeTerminalFixture(24)
    await fixture.terminal.spawn(
      [binary!, 'manifest', 'setup', '--header=compact'],
      {
        cwd: fixture.cwd,
        env: {
          ...openTuiTerminalEnv,
          NO_COLOR: '',
          CI: '',
          SOCKET_CLI_CONFIG: '{}',
        },
      },
    )
    await fixture.terminal.waitFor(
      'Select ecosystem manifest generator to configure',
      30_000,
    )
    await fixture.terminal.waitForStable(150, 10_000)
    const menu = await captureCheckpoint(fixture.terminal, 'menu')
    fixture.terminal.press('ArrowUp')
    await fixture.terminal.waitForStable(150, 10_000)
    const selected = await captureCheckpoint(fixture.terminal, 'exit-selected')
    fixture.terminal.press('Enter')
    await fixture.terminal.waitFor('User canceled', 30_000)
    await expect
      .poll(() => fixture.terminal.exitInfo, { timeout: 30_000 })
      .toBe('exit=0')
    fixture.normalizer.flush()
    const canceled = await captureCheckpoint(fixture.terminal, 'canceled')
    await expectTerminalAnimation(createRecording([menu, selected, canceled]), {
      flow: 'manifest-setup',
      ...terminalSnapshotPaths(),
      expectedSequence: ['menu', 'exit-selected', 'canceled'],
      durations: [850, 850, 1100],
    })
  }, 60_000)
})
