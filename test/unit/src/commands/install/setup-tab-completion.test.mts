import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, it, vi } from 'vitest'

import { generateBashCompletion } from '../../../../../scripts/refresh/completion.mts'
import { cmdInstallCompletion } from '../../../../../src/commands/install/cmd-install-completion.mts'
import { refreshNativeCompletion } from '../../../../../src/commands/install/refresh-native-completion.mts'
import { setupTabCompletion } from '../../../../../src/commands/install/setup-tab-completion.mts'
import { cmdUninstallCompletion } from '../../../../../src/commands/uninstall/cmd-uninstall-completion.mts'
import { teardownTabCompletion } from '../../../../../src/commands/uninstall/teardown-tab-completion.mts'
import { postinstallWrapper } from '../../../../../src/commands/wrapper/postinstall-wrapper.mts'
import {
  bashDropInPath,
  getBashrcDetails,
  installBashDropIn,
} from '../../../../../src/utils/completion.mts'
import { logger } from '../../../../../src/utils/logger.mts'

const paths = vi.hoisted(() => ({
  homePath: '',
  socketAppDataPath: '',
  distPath: '',
}))
vi.mock('../../../../../src/constants.mts', async importOriginal => {
  const original =
    await importOriginal<typeof import('../../../../../src/constants.mts')>()
  return {
    ...original,
    default: new Proxy(original.default, {
      get(target, key, receiver) {
        return Object.hasOwn(paths, key)
          ? Reflect.get(paths, key)
          : Reflect.get(target, key, receiver)
      },
    }),
  }
})

it.skipIf(process.platform === 'win32')(
  'installs from dist in the source CLI and keeps native and npm aliases independent',
  async ({ onTestFinished }) => {
    const home = await mkdtemp(path.join(tmpdir(), 'socket completion-'))
    onTestFinished(() => {
      vi.unstubAllEnvs()
      return rm(home, { recursive: true, force: true })
    })
    paths.homePath = home
    paths.socketAppDataPath = path.join(home, 'socket', 'settings')
    paths.distPath = path.join(home, 'dist')
    await mkdir(paths.distPath)
    const rc = path.join(home, '.bashrc')
    const oldScript = path.join(
      home,
      'socket',
      'completion',
      'socket-completion.bash',
    )
    await writeFile(
      rc,
      `# Socket CLI completion for "nativecli"
if [ -f "${oldScript}" ]; then
    # Load the tab completion script
    source "${oldScript}"
    # Tell bash to use this function for tab completion of this function
    complete -F _socket_completion nativecli
fi
`,
    )
    const install = async (native: boolean, alias: string) => {
      await writeFile(
        path.join(paths.distPath, 'socket-completion.bash'),
        await generateBashCompletion(native),
      )
      vi.stubEnv('SOCKET_SEA_BUILD', String(native))
      const result = await setupTabCompletion(alias)
      expect(result.ok).toBe(true)
    }
    await install(true, 'nativecli')
    expect(await readFile(rc, 'utf8')).not.toContain(oldScript)
    vi.stubEnv('SOCKET_SEA_BUILD', 'false')
    const npmDetails = getBashrcDetails('npmcli')
    if (!npmDetails.ok) {
      throw new Error(npmDetails.message)
    }
    const installed = await readFile(rc, 'utf8')
    await writeFile(rc, installed + npmDetails.data.legacyBashrcLoaders[0]!)
    await install(false, 'npmcli')
    expect(await readFile(rc, 'utf8')).toBe(
      installed + npmDetails.data.toAddToBashrc,
    )
    const output = execFileSync(
      'bash',
      [
        '--noprofile',
        '--norc',
        '-c',
        `
        source "$1"
        for alias in nativecli npmcli; do
          registration=$(complete -p "$alias")
          fn=\${registration#*-F }
          COMP_WORDS=("$alias" --he)
          COMP_CWORD=1
          "\${fn%% *}"
          printf '%s\\n' "\${COMPREPLY[*]}"
        done
      `,
        'bash',
        rc,
      ],
      { encoding: 'utf8' },
    )
    const [native, npm] = output.trim().split('\n')
    expect(native).toContain('--header')
    expect(native).not.toContain('--help-full')
    expect(npm).toContain('--help-full')
    expect(npm).not.toContain('--header')
    expect(await teardownTabCompletion('npmcli')).toMatchObject({
      data: { action: 'removed', left: ['nativecli'] },
    })
  },
)

it.skipIf(process.platform === 'win32')(
  'sets up native completion without editing a fresh Bash profile',
  async ({ onTestFinished }) => {
    const home = await mkdtemp(path.join(tmpdir(), 'socket completion-'))
    onTestFinished(() => {
      vi.unstubAllEnvs()
      return rm(home, { recursive: true, force: true })
    })
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    vi.stubEnv('BASH_COMPLETION_USER_DIR', '')
    vi.stubEnv('XDG_DATA_HOME', path.join(home, 'share'))
    paths.homePath = home
    paths.socketAppDataPath = path.join(home, 'socket', 'settings')
    paths.distPath = path.join(home, 'dist')
    await mkdir(paths.distPath)
    const bin = path.join(home, 'bin')
    await mkdir(bin)
    const executable = path.join(bin, 'socket')
    const source = path.join(paths.distPath, 'socket-completion.bash')
    await writeFile(executable, '', { mode: 0o755 })
    await writeFile(source, '_socket_sea_completion() { return 0; }\n')
    const rc = path.join(home, '.bashrc')
    await writeFile(rc, '# My shell profile\n')
    const dropIn = path.join(
      home,
      'share',
      'bash-completion',
      'completions',
      'socket',
    )

    await refreshNativeCompletion('install', executable)

    expect(await readFile(rc, 'utf8')).toBe('# My shell profile\n')
    expect(
      execFileSync(
        'bash',
        [
          '--noprofile',
          '--norc',
          '-c',
          'PATH="$1:$PATH"; source "$2"; complete -p socket',
          'bash',
          bin,
          dropIn,
        ],
        { encoding: 'utf8' },
      ),
    ).toContain('_socket_sea_completion')

    const manual = await setupTabCompletion('socket')
    expect(manual.ok).toBe(true)
    if (manual.ok) {
      expect(manual.data.loadCommand).toContain('&& complete ')
    }

    const otherBin = path.join(home, 'other-bin')
    await mkdir(otherBin)
    await writeFile(path.join(otherBin, 'socket'), '', { mode: 0o755 })
    execFileSync('bash', [
      '--noprofile',
      '--norc',
      '-c',
      'PATH="$1:$PATH"; source "$2"; ! complete -p socket 2>/dev/null',
      'bash',
      otherBin,
      dropIn,
    ])
    await writeFile(source, '# Updated completion\n')
    await refreshNativeCompletion('upgrade', executable)
    const details = getBashrcDetails('socket')
    if (!details.ok) {
      throw new Error(details.message)
    }
    expect(await readFile(details.data.targetPath, 'utf8')).toBe(
      '# Updated completion\n',
    )
    await writeFile(source, '# Refreshed completion\n')
    await refreshNativeCompletion('refresh', executable)
    await expect(readFile(details.data.targetPath, 'utf8')).resolves.toBe(
      '# Refreshed completion\n',
    )
    expect(await readFile(rc, 'utf8')).toBe('# My shell profile\n')

    const first = await stat(details.data.targetPath)
    await refreshNativeCompletion('upgrade', executable)
    const second = await stat(details.data.targetPath)
    expect(second.ino).toBe(first.ino)

    await rm(source)
    await refreshNativeCompletion('refresh', executable)
    await expect(readFile(details.data.targetPath, 'utf8')).resolves.toBe(
      '# Refreshed completion\n',
    )
    expect(await teardownTabCompletion('socket')).toMatchObject({
      data: { action: 'removed' },
    })
    await writeFile(source, '# Updated completion\n')
    await refreshNativeCompletion('upgrade', executable)
    await expect(readFile(dropIn, 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })

    await writeFile(dropIn, '# Custom completion\n')
    await refreshNativeCompletion('install', executable)
    expect(await readFile(dropIn, 'utf8')).toBe('# Custom completion\n')
  },
)

it.skipIf(process.platform === 'win32')(
  'moves only the managed default entry when native Socket owns the command',
  async ({ onTestFinished }) => {
    const home = await mkdtemp(path.join(tmpdir(), 'socket completion-'))
    onTestFinished(() => {
      vi.unstubAllEnvs()
      return rm(home, { recursive: true, force: true })
    })
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    vi.stubEnv('BASH_COMPLETION_USER_DIR', path.join(home, 'bash-completion'))
    paths.homePath = home
    paths.socketAppDataPath = path.join(home, 'socket', 'settings')
    paths.distPath = path.join(home, 'dist')
    await mkdir(paths.distPath)
    await writeFile(
      path.join(paths.distPath, 'socket-completion.bash'),
      '# Native completion\n',
    )
    const setup = getBashrcDetails('socket')
    const alias = getBashrcDetails('other-socket')
    if (!setup.ok || !alias.ok) {
      throw new Error('Missing test completion script')
    }
    const options = setup.data
    const other = alias.data.legacyBashrcLoaders[0]!
    const rc = path.join(home, '.bashrc')
    const [old, native] = options.legacyBashrcLoaders as [string, string]
    expect(native).toContain('complete -F _socket_sea_completion socket')
    await writeFile(rc, old + other + native + old)

    await refreshNativeCompletion('refresh')
    expect(await readFile(rc, 'utf8')).toBe(old + other + native + old)

    await refreshNativeCompletion('upgrade')
    expect(await readFile(rc, 'utf8')).toBe(options.toAddToBashrc + other)
    await expect(readFile(options.targetPath, 'utf8')).resolves.toBe(
      '# Native completion\n',
    )
  },
)

it.skipIf(process.platform === 'win32')(
  'installs manual drop-ins for each build without replacing custom registrations',
  async ({ onTestFinished }) => {
    const home = await mkdtemp(path.join(tmpdir(), "socket's completion-"))
    onTestFinished(() => {
      vi.unstubAllEnvs()
      return rm(home, { recursive: true, force: true })
    })
    const userDir = path.join(home, 'bash-completion')
    vi.stubEnv('BASH_COMPLETION_USER_DIR', userDir)
    paths.homePath = home
    paths.socketAppDataPath = path.join(home, 'socket', 'settings')
    paths.distPath = path.join(home, 'dist')
    await mkdir(paths.distPath)
    await writeFile(path.join(paths.distPath, 'socket-completion.bash'), '')
    const rc = path.join(home, '.bashrc')
    const profile = '# Custom profile\n'
    await writeFile(rc, profile)

    const install = async (targetName: string, native: boolean) => {
      vi.stubEnv('SOCKET_SEA_BUILD', String(native))
      const result = await setupTabCompletion(targetName)
      if (!result.ok) {
        throw new Error(result.message)
      }
      return result.data
    }

    const npm = path.join(userDir, 'completions', 'socket')
    const native = path.join(userDir, 'completions', 'sd')
    expect((await install('socket', false)).dropIn).toBe(npm)
    expect((await install('sd', true)).dropIn).toBe(native)
    expect((await install('sd', true)).dropIn).toBe(native)
    expect((await install('socket', true)).dropIn).toBeUndefined()
    const output = execFileSync(
      'bash',
      [
        '--noprofile',
        '--norc',
        '-c',
        'source "$1"; source "$2"; complete -p socket sd',
        'bash',
        npm,
        native,
      ],
      { encoding: 'utf8' },
    )
    expect(output).toContain('_socket_completion socket')
    expect(output).toContain('_socket_sea_completion sd')

    await teardownTabCompletion('socket')
    expect(await readFile(npm, 'utf8')).toContain('npm Bash completion')
    const custom = path.join(userDir, 'completions', 'custom')
    await writeFile(custom, '# Custom completion\n')
    expect((await install('custom', true)).dropIn).toBeUndefined()
    await teardownTabCompletion('custom')
    expect(await readFile(custom, 'utf8')).toBe('# Custom completion\n')
    expect((await install('./sd', true)).dropIn).toBeUndefined()
    expect((await install('..', true)).dropIn).toBeUndefined()

    expect(await teardownTabCompletion('sd')).toMatchObject({
      data: { action: 'removed' },
    })
    await expect(readFile(native, 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(await readFile(rc, 'utf8')).toBe(profile)
  },
)

it('updates an installed completion script without modifying the shell profile', async ({
  onTestFinished,
}) => {
  const home = await mkdtemp(path.join(tmpdir(), 'socket-postinstall-'))
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await rm(home, { recursive: true, force: true })
  })
  paths.homePath = home
  paths.socketAppDataPath = path.join(home, 'socket', 'settings')
  paths.distPath = path.join(home, 'dist')
  await mkdir(paths.distPath)
  const script = path.join(paths.distPath, 'socket-completion.bash')
  await writeFile(script, '# refreshed completion')
  const rc = path.join(home, '.bashrc')
  await writeFile(rc, '# keep existing shell profile')
  const details = getBashrcDetails('socket')
  if (!details.ok) {
    throw new Error(details.message)
  }
  const info = vi.spyOn(logger, 'log').mockReturnValue(logger)
  const success = vi.spyOn(logger, 'success').mockReturnValue(logger)
  await postinstallWrapper()
  expect(info).toHaveBeenCalledWith(
    expect.stringContaining('socket install completion'),
  )
  await mkdir(path.dirname(details.data.targetPath), { recursive: true })
  await writeFile(details.data.targetPath, '# old completion')
  await postinstallWrapper()
  expect(success).toHaveBeenCalledWith(
    'Updated the installed Socket tab completion script',
  )
  expect(await readFile(details.data.targetPath, 'utf8')).toBe(
    '# refreshed completion',
  )
  expect(await readFile(rc, 'utf8')).toBe('# keep existing shell profile')
})

it.skipIf(process.platform === 'win32')(
  'installs and removes an alias through the completion commands',
  async ({ onTestFinished }) => {
    const home = await mkdtemp(
      path.join(tmpdir(), 'socket-completion-command-'),
    )
    const exitCode = process.exitCode
    onTestFinished(async () => {
      process.exitCode = exitCode
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      await rm(home, { force: true, recursive: true })
    })
    paths.homePath = home
    paths.socketAppDataPath = path.join(home, 'socket', 'settings')
    paths.distPath = path.join(home, 'dist')
    vi.stubEnv('BASH_COMPLETION_USER_DIR', path.join(home, 'completions'))
    vi.stubEnv('SOCKET_SEA_BUILD', 'false')
    await mkdir(paths.distPath)
    await writeFile(
      path.join(paths.distPath, 'socket-completion.bash'),
      '# Bash completion',
    )
    const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
    const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
    const install = { parentName: 'socket install' }
    const uninstall = { parentName: 'socket uninstall' }
    const profile = path.join(home, '.bashrc')

    await cmdInstallCompletion.run(['--dry-run'], import.meta, install)
    await expect(readFile(profile)).rejects.toMatchObject({ code: 'ENOENT' })
    const existing = getBashrcDetails('./sd')
    if (!existing.ok) {
      throw new Error(existing.message)
    }
    await writeFile(profile, existing.data.toAddToBashrc)
    await cmdInstallCompletion.run(['./sd'], import.meta, install)
    expect(await readFile(profile, 'utf8')).toContain(
      'complete -o filenames -F _socket_completion ./sd',
    )
    expect(log).toHaveBeenCalledWith(
      'Your ~/.bashrc loads Socket completion in new shells.',
    )
    await cmdUninstallCompletion.run(
      ['./sd', '--dry-run'],
      import.meta,
      uninstall,
    )
    expect(await readFile(profile, 'utf8')).toContain('./sd')
    await cmdUninstallCompletion.run(['./sd'], import.meta, uninstall)
    expect(await readFile(profile, 'utf8')).not.toContain('./sd')
    expect(log).toHaveBeenCalledWith('  complete -r ./sd')
    await cmdInstallCompletion.run(['sd'], import.meta, install)
    expect(log).toHaveBeenCalledWith(
      'Bash Completion loads this file when you press Tab.',
    )
    await cmdInstallCompletion.run(['bad name'], import.meta, install)
    expect(process.exitCode).toBe(1)
    expect(fail).toHaveBeenCalledWith(
      expect.stringContaining('Use a command name or path'),
    )
  },
)

it('reports a missing completion script before changing a shell profile', async ({
  onTestFinished,
}) => {
  const previous = { ...paths }
  const home = await mkdtemp(path.join(tmpdir(), 'socket-missing-completion-'))
  onTestFinished(() => {
    Object.assign(paths, previous)
    return rm(home, { recursive: true, force: true })
  })
  paths.homePath = home
  paths.distPath = path.join(home, 'dist')
  paths.socketAppDataPath = path.join(home, 'settings')
  expect(getBashrcDetails('socket')).toMatchObject({
    ok: false,
    message: 'Tab Completion script not found',
    cause: expect.stringContaining('socket-completion.bash'),
  })
  await expect(readFile(path.join(home, '.bashrc'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

it('uses the home data location when Bash completion has no absolute XDG directory', async ({
  onTestFinished,
}) => {
  const previous = paths.homePath
  const home = await mkdtemp(path.join(tmpdir(), 'socket-completion-path-'))
  onTestFinished(() => {
    paths.homePath = previous
    vi.unstubAllEnvs()
    return rm(home, { recursive: true, force: true })
  })
  vi.stubEnv('BASH_COMPLETION_USER_DIR', undefined)
  vi.stubEnv('XDG_DATA_HOME', 'relative-data')
  paths.homePath = ''
  expect(bashDropInPath('socket')).toBeUndefined()
  paths.homePath = home
  expect(bashDropInPath('socket')).toBe(
    path.join(
      home,
      '.local',
      'share',
      'bash-completion',
      'completions',
      'socket',
    ),
  )
})

it.skipIf(process.platform === 'win32')(
  'leaves a directory at the completion script path untouched during refresh',
  async ({ onTestFinished }) => {
    const previous = { ...paths }
    const home = await mkdtemp(
      path.join(tmpdir(), 'socket-completion-directory-'),
    )
    onTestFinished(async () => {
      Object.assign(paths, previous)
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    })
    paths.homePath = home
    paths.socketAppDataPath = path.join(home, 'settings')
    paths.distPath = path.join(home, 'dist')
    vi.stubEnv('SOCKET_SEA_BUILD', 'false')
    vi.stubEnv('BASH_COMPLETION_USER_DIR', path.join(home, 'completions'))
    await mkdir(paths.distPath)
    await writeFile(
      path.join(paths.distPath, 'socket-completion.bash'),
      '# New completion',
    )
    const completion = getBashrcDetails('socket')
    if (!completion.ok) {
      throw new Error(completion.message)
    }
    await mkdir(completion.data.targetPath, { recursive: true })
    const retained = path.join(completion.data.targetPath, 'keep')
    await writeFile(retained, 'directory contents')

    await refreshNativeCompletion('refresh')
    await expect(readFile(retained, 'utf8')).resolves.toBe('directory contents')
    await expect(readFile(path.join(home, '.bashrc'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  },
)

it('preserves a regular file that blocks completion installation', async ({
  onTestFinished,
}) => {
  const home = await mkdtemp(path.join(tmpdir(), 'socket-completion-write-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const parent = path.join(home, 'existing-file')
  await writeFile(parent, 'preserve')
  const install = installBashDropIn(path.join(parent, 'socket'), {
    sourcingCommand: 'source ./socket-completion.bash',
    completionCommand: 'complete -F _socket_completion socket',
  })
  if (process.platform === 'win32') {
    await expect(install).resolves.toBe(false)
  } else {
    await expect(install).rejects.toThrow()
  }
  await expect(readFile(parent, 'utf8')).resolves.toBe('preserve')
})

it('reports when no app data directory is available for completion', () => {
  paths.socketAppDataPath = ''
  expect(getBashrcDetails('socket', false)).toMatchObject({
    ok: false,
    message: 'Could not determine config directory',
  })
})

it('reports a denied Bash drop-in publication and cleans up its temporary file', async ({
  onTestFinished,
}) => {
  const home = await mkdtemp(path.join(tmpdir(), 'socket-completion-denied-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const dropIn = path.join(home, 'socket')
  const denied = Object.assign(new Error('Access denied'), { code: 'EACCES' })
  const link = vi.spyOn(fs, 'link').mockRejectedValueOnce(denied)
  try {
    await expect(
      installBashDropIn(dropIn, {
        completionCommand: 'complete -F _socket_completion socket',
        sourcingCommand: 'source completion.bash',
      }),
    ).rejects.toBe(denied)
    expect(await fs.readdir(home)).toEqual([])
  } finally {
    link.mockRestore()
  }
})

it('keeps the install usable when an existing completion script cannot be replaced', async ({
  onTestFinished,
}) => {
  const home = await mkdtemp(
    path.join(tmpdir(), 'socket-postinstall-obstructed-'),
  )
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  paths.homePath = home
  paths.socketAppDataPath = path.join(home, 'socket', 'settings')
  paths.distPath = path.join(home, 'dist')
  await mkdir(paths.distPath)
  await writeFile(path.join(paths.distPath, 'socket-completion.bash'), '# new')
  const details = getBashrcDetails('socket')
  if (!details.ok) {
    throw new Error(details.message)
  }
  await mkdir(details.data.targetPath, { recursive: true })
  const info = vi.spyOn(logger, 'log').mockReturnValue(logger)
  onTestFinished(() => {
    info.mockRestore()
  })
  await expect(postinstallWrapper()).resolves.toBeUndefined()
  expect(info).toHaveBeenCalledWith(
    expect.stringContaining('socket install completion'),
  )
  expect((await stat(details.data.targetPath)).isDirectory()).toBe(true)
})
