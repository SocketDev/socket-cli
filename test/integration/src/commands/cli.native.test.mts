import { promises as fs } from 'node:fs'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { terminalSnapshotPaths } from '../../../../scripts/paths/terminal-tests.mts'
import {
  CDXGEN_FIXTURE_OUTPUT,
  assertCdxgenFixtureOutput,
  writeCdxgenFixture,
} from '../../../../scripts/sea/build/cdxgen-fixture.mts'
import {
  captureFlow,
  createNativeTerminalFixture,
  readNativeTestEnvironment,
} from '../../../../scripts/test/native/harness.mts'
import {
  captureCheckpoint,
  createRecording,
  expectTerminalAnimation,
} from '../../../../scripts/test/termless/animation.mts'
import {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../src/constants.mts'
import { additionalFirewallCommands } from '../../../../src/sea/firewall.mts'
import { discoverNativeCommandPaths } from '../../../lib/native/command-inventory.mts'
import {
  humanSession,
  openTuiTerminalEnv,
} from '../../../lib/termless/opentui-env.mts'

const { binary, nodeVersion } = readNativeTestEnvironment()

const screenshotPaths = terminalSnapshotPaths()

const commandPaths = [
  'pip',
  'uv',
  'cargo',
  'go',
  'gem',
  'bundle',
  'bundler',
  'nuget',
  'mvn',
  'gradle',
  'poetry',
  'analytics',
  'audit-log',
  'ci',
  'cdxgen',
  'config',
  'deps',
  'fix',
  'install',
  'json',
  'license',
  'login',
  'logout',
  'manifest',
  'npm',
  'npx',
  'pnpm',
  'oops',
  'optimize',
  'org',
  'package',
  'patch',
  'raw-npm',
  'raw-npx',
  'repository',
  'scan',
  'security',
  'sfw',
  'threat-feed',
  'uninstall',
  'wrapper',
  'yarn',
  'config auto',
  'config get',
  'config list',
  'config set',
  'config unset',
  'install completion',
  'uninstall completion',
  'manifest auto',
  'manifest bazel',
  'manifest cdxgen',
  'manifest conda',
  'manifest dotnet',
  'manifest dynamic-sbom-inference',
  'manifest gradle',
  'manifest kotlin',
  'manifest maven',
  'manifest scala',
  'manifest setup',
  'org deps',
  'org list',
  'org quota',
  'org policy',
  'org policy security',
  'org policy license',
  'package score',
  'package shallow',
  'repository create',
  'repository view',
  'repository list',
  'repository del',
  'repository update',
  'scan create',
  'scan del',
  'scan diff',
  'scan github',
  'scan list',
  'scan metadata',
  'scan reach',
  'scan reach-sarif',
  'scan report',
  'scan setup',
  'scan view',
] as const

it('keeps the native help matrix aligned with registered commands', async () => {
  expect([...commandPaths].sort()).toEqual(
    [
      ...(await discoverNativeCommandPaths()),
      ...Object.keys(additionalFirewallCommands()),
    ].sort(),
  )
})

for (const commandPath of commandPaths) {
  const args = [...commandPath.split(' '), FLAG_HELP]
  const flow = `socket-help-${commandPath.replaceAll(' ', '-')}`
  it(`captures native help for ${commandPath}`, async () => {
    await captureFlow({
      flow,
      args,
      expectedText: commandPath,
      exitCode: 0,
      cols: 140,
      rows: 200,
    })
  }, 60_000)
}

for (const patchCommand of [
  'apply',
  'rollback',
  'get',
  'scan',
  'list',
  'remove',
  'repair',
]) {
  it(`captures bundled patch help for ${patchCommand}`, async () => {
    await captureFlow({
      flow: `socket-patch-${patchCommand}-help`,
      args: ['patch', patchCommand, FLAG_HELP],
      expectedText: `Usage: socket-patch ${patchCommand}`,
      exitCode: 0,
      cols: 140,
      rows: 400,
    })
  }, 60_000)
}

it('captures bundled socket-patch version', async () => {
  const packageMetadata = JSON.parse(
    await fs.readFile(path.join(process.cwd(), 'package.json'), 'utf8'),
  ) as { dependencies: { '@socketsecurity/socket-patch': string } }
  await captureFlow({
    flow: 'socket-patch-version',
    args: ['patch', '--version'],
    expectedText: `socket-patch ${packageMetadata.dependencies['@socketsecurity/socket-patch']}`,
    exitCode: 0,
    rows: 12,
    checkpointName: 'version',
  })
}, 30_000)

describe('native Socket CLI', () => {
  it('prints root help and starts the CLI from the native executable', async () => {
    await captureFlow({
      flow: 'socket-help',
      env: humanSession,
      args: [FLAG_HELP],
      expectedText: 'CLI for Socket.dev',
      exitCode: 0,
      rows: 400,
      cols: 140,
    })
  }, 30_000)

  it('runs a local dry-run command through the native executable', async () => {
    await captureFlow({
      flow: 'socket-manifest-dry-run',
      args: [
        'manifest',
        'auto',
        FLAG_DRY_RUN,
        FLAG_CONFIG,
        '{"apiToken":"fakeToken"}',
      ],
      expectedText: '[DryRun]',
      exitCode: 0,
      rows: 12,
      checkpointName: 'dry-run',
      env: { SOCKET_CLI_CONFIG: '{"apiToken":"fakeToken"}' },
    })
  }, 30_000)

  it('rejects unsupported cdxgen project types before helper execution', async () => {
    await captureFlow({
      flow: 'socket-cdxgen-unsupported-type',
      args: ['manifest', 'cdxgen', '--type', 'pnpm', FLAG_CONFIG, '{}'],
      expectedText: 'supports only npm projects',
      exitCode: 1,
      rows: 12,
      checkpointName: 'unsupported-type',
      env: {},
    })
  }, 30_000)

  it.each(['npm', 'yarn'] as const)(
    'captures the bundled cdxgen SBOM for %s',
    async mode => {
      await captureFlow({
        flow: `socket-cdxgen-${mode}`,
        args: ['manifest', 'cdxgen', '--type', 'npm', FLAG_CONFIG, '{}'],
        expectedText: `${CDXGEN_FIXTURE_OUTPUT} created!`,
        exitCode: 0,
        cols: 140,
        rows: 24,
        checkpointName: 'sbom',
        prepare: ({ cwd }) => writeCdxgenFixture(cwd, mode),
        verify: ({ cwd }) => assertCdxgenFixtureOutput(cwd, mode),
      })
    },
    60_000,
  )

  it('captures the bundled uv version in the SEA smoke test', async () => {
    await captureFlow({
      flow: 'socket-sea-uv',
      args: ['sea', 'smoke-test'],
      expectedText: 'uv ',
      exitCode: 0,
      checkpointName: 'version',
    })
  }, 60_000)

  it('captures the scan setup selection and cancellation interaction', async () => {
    const fixture = await createNativeTerminalFixture(24)
    const { cwd, normalizer, terminal } = fixture
    // ConPTY wraps this notice before the snapshot can mask the path.
    if (process.platform === 'win32') {
      expect(
        `ℹ No socket.json found at ${cwd}, will generate a new one`.length,
      ).toBeLessThan(terminal.cols)
    }
    await terminal.spawn(
      [binary!, 'scan', 'setup', '--header=compact', FLAG_CONFIG, '{}'],
      {
        cwd,
        env: { ...openTuiTerminalEnv, NO_COLOR: '', CI: '' },
      },
    )
    await terminal.waitFor('Which command do you want to set up?', 30_000)
    await terminal.waitForStable(150, 10_000)
    // The shortcut name varies by OS. Check it directly and compare all
    // rows above the legend with the same snapshot on every platform.
    const enter = process.platform === 'darwin' ? '↵' : 'Enter'
    const legend = '↑↓ Move   ' + enter + ' Begin   q/esc Quit'
    const footer = terminal.findText(legend)
    expect(footer).toBeTruthy()
    const region = { firstRow: 0, rowCount: footer!.row }
    const menu = await captureCheckpoint(terminal, 'menu', region)
    terminal.press('ArrowDown')
    await terminal.waitFor('❯ socket scan github')
    await terminal.waitForStable(150, 10_000)
    expect(terminal.findText(legend)).toMatchObject({
      row: footer!.row,
      col: footer!.col,
    })
    const github = await captureCheckpoint(terminal, 'github-selected', region)
    terminal.press('Escape')
    await expect
      .poll(() => terminal.exitInfo, { timeout: 30_000 })
      .toBe('exit=0')
    await expect(
      fs.readFile(path.join(cwd, 'socket.json')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    normalizer.flush()
    const canceled = await captureCheckpoint(terminal, 'canceled')
    await expectTerminalAnimation(createRecording([menu, github, canceled]), {
      flow: 'socket-scan-setup',
      ...screenshotPaths,
      expectedSequence: ['menu', 'github-selected', 'canceled'],
      durations: [850, 850, 1100],
    })
  }, 60_000)

  it('points users to firewall setup without changing their shell profile', async () => {
    const { cwd, terminal } = await createNativeTerminalFixture(18)
    const profile = path.join(cwd, '.bashrc')
    await fs.writeFile(profile, '# existing profile\n')
    await terminal.spawn([binary!, 'wrapper', '--postinstall'], {
      cwd,
      env: { ...openTuiTerminalEnv, HOME: cwd, USERPROFILE: cwd, CI: '' },
    })
    await terminal.waitFor('socket sfw on')
    await expect
      .poll(() => terminal.exitInfo, { timeout: 10_000 })
      .toBe('exit=0')
    expect(await fs.readFile(profile, 'utf8')).toBe('# existing profile\n')
  }, 60_000)

  it('masks an API token while editing and canceling login', async () => {
    const { cwd, terminal } = await createNativeTerminalFixture(14)
    // Login checks for the presence of CI, even when the value is empty.
    vi.stubEnv('CI', undefined)
    try {
      await terminal.spawn([binary!, 'login', '--api-token'], {
        cwd,
        env: {
          ...openTuiTerminalEnv,
          FORCE_HYPERLINK: '1',
          HOME: cwd,
          USERPROFILE: cwd,
        },
      })
    } finally {
      vi.unstubAllEnvs()
    }
    await terminal.waitFor('(input hidden)')
    const value = 'example-only'
    terminal.type(value)
    await terminal.waitFor('•'.repeat(value.length))
    terminal.press('Backspace')
    await terminal.waitForStable(150, 10_000)
    expect(terminal.screen.getText()).toContain('•'.repeat(value.length - 1))
    expect(terminal.output.getText()).not.toContain(value)
    await expectTerminalAnimation(
      createRecording([await captureCheckpoint(terminal, 'password')]),
      {
        flow: 'socket-login-password',
        ...screenshotPaths,
        expectedSequence: ['password'],
      },
    )
    terminal.press('Escape')
    await terminal.waitFor('Canceled by user')
    await expect
      .poll(() => terminal.exitInfo, { timeout: 10_000 })
      .toBe('exit=0')
  }, 60_000)

  it('lets scan setup users replace and edit suggested text', async () => {
    const { cwd, terminal } = await createNativeTerminalFixture(24)
    await fs.writeFile(
      path.join(cwd, 'socket.json'),
      JSON.stringify({
        defaults: {
          scan: { create: { repo: 'old-repo', workspace: 'old-workspace' } },
        },
      }),
    )
    await terminal.spawn(
      [binary!, 'scan', 'setup', '--header=compact', FLAG_CONFIG, '{}'],
      {
        cwd,
        env: { ...openTuiTerminalEnv, NO_COLOR: '', CI: '' },
      },
    )
    await terminal.waitFor('Which command do you want to set up?')
    terminal.press('Enter')
    await terminal.waitFor('old-repo')
    terminal.type('new-repo')
    await terminal.waitFor('new-repo')
    expect(terminal.screen.getText()).not.toContain('old-repo')
    await expectTerminalAnimation(
      createRecording([await captureCheckpoint(terminal, 'input')]),
      {
        flow: 'socket-scan-text-input',
        ...screenshotPaths,
        expectedSequence: ['input'],
      },
    )

    terminal.press('Enter')
    await terminal.waitFor('old-workspace')
    terminal.press('Tab')
    terminal.type('-edited')
    await terminal.waitFor('old-workspace-edited')

    terminal.press('Escape')
    await terminal.waitFor('User canceled')
    await expect
      .poll(() => terminal.exitInfo, { timeout: 10_000 })
      .toBe('exit=0')
  }, 60_000)
})
