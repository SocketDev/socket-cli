import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, it, vi } from 'vitest'

import { generateBashCompletion } from '../../../../../scripts/refresh/completion.mts'
import { setupTabCompletion } from '../../../../../src/commands/install/setup-tab-completion.mts'
import { teardownTabCompletion } from '../../../../../src/commands/uninstall/teardown-tab-completion.mts'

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
    await install(false, 'npmcli')
    // Reinstalling over the previous npm loader updates it in place.
    const installed = await readFile(rc, 'utf8')
    const legacy = installed.replace(
      'complete -o filenames -F _socket_completion',
      'complete -F _socket_completion',
    )
    expect(legacy).not.toBe(installed)
    await writeFile(rc, legacy)
    await setupTabCompletion('npmcli')
    expect(await readFile(rc, 'utf8')).toBe(installed)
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
