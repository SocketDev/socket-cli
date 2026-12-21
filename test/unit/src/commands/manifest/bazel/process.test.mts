import childProcess from 'node:child_process'
import {
  chmodSync,
  existsSync,
  promises as fs,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { rm as rmAsync } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import cmdShim from 'cmd-shim'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resolveBazelBinary } from '../../../../../../src/commands/manifest/bazel/bin-detect.mts'
import {
  cleanUpBazelOutputRoot,
  makeBazelOutputUserRoot,
  removeBazelTempdir,
  shutDownBazelServer,
} from '../../../../../../src/commands/manifest/bazel/cleanup.mts'
import {
  BazelTimeoutError,
  getBazelEnvironment,
  prependBazelPath,
  resolveBazelExecutable,
  spawnBazel,
} from '../../../../../../src/commands/manifest/bazel/process.mts'
import { splitBazelFlags } from '../../../../../../src/commands/manifest/bazel/query-runner.mts'
import * as bin from '../../../../../../src/utils/bin.mts'
import { logger } from '../../../../../../src/utils/logger.mts'

const ARGUMENTS = [
  '',
  'attr("tags", "\\bmaven_coordinates=", @maven//...)',
  '--bazelrc=C:\\Program Files\\Bazel\\custom.bazelrc',
  'C:\\path with spaces\\',
  'quotes "inside" values',
  '&echo injected>bad.txt',
  'literal|pipe<>!^()',
  '%SOCKET_BAZEL_LITERAL%',
  '$HOME `command` $(command)',
  'unicodé',
]

const LAUNCHER = `const fs = require('node:fs')
const record = { args: process.argv.slice(2), cwd: process.cwd(), marker: process.env.SOCKET_BAZEL_LITERAL }
if (process.env.SOCKET_BAZEL_RECORD) { fs.writeFileSync(process.env.SOCKET_BAZEL_RECORD, JSON.stringify(record)) }
process.stdout.write(JSON.stringify(record))
`

function readServerCalls(record: string): unknown[] {
  return readFileSync(record, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
}

describe('Bazel process invocation', () => {
  let cwd: string
  let launcher: string
  const servers: number[] = []

  beforeEach(() => {
    cwd = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'bazel process ')))
    launcher = path.join(cwd, 'launcher.cjs')
    writeFileSync(launcher, LAUNCHER)
  })

  afterEach(async () => {
    for (const pid of servers.splice(0)) {
      if (isAlive(pid)) {
        process.kill(pid, 'SIGKILL')
        // eslint-disable-next-line no-await-in-loop -- Wait for each server to release Windows file handles.
        expect(await waitForExit(pid)).toBe(true)
      }
    }
    await rmAsync(cwd, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    })
  })

  it('prepends the launcher directory without changing the source environment', () => {
    const env = { PATH: 'existing' }
    const search = prependBazelPath(env, cwd)
    expect(search.PATH).toBe(`${cwd}${path.delimiter}existing`)
    expect(env.PATH).toBe('existing')
    expect(prependBazelPath({}, cwd).PATH).toBe(`${cwd}${path.delimiter}`)
  })

  it('reports a missing executable even when the child has no PID', async () => {
    const binary = path.join(
      cwd,
      process.platform === 'win32' ? 'missing.exe' : 'missing',
    )
    await expect(spawnBazel(binary, [], { cwd })).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(
      spawnBazel(binary, [], { cwd, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    const controller = new AbortController()
    const pending = spawnBazel(binary, [], { cwd, signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('preserves timeout diagnostics when Bazel provides no captured output', () => {
    const cause = new Error('process did not start')
    expect(new BazelTimeoutError(25, cause)).toMatchObject({
      cause,
      message: 'Bazel did not finish within 25ms',
      stderr: '',
      stdout: '',
    })
  })

  it('passes arguments unchanged to a native executable', async () => {
    // Use the actual Node executable rather than copying it. Node 26 builds on
    // macOS dynamically link libnode via @rpath, which a copied binary cannot
    // resolve from this temporary directory.
    const executable = process.execPath
    const result = await spawnBazel(executable, [launcher, ...ARGUMENTS], {
      cwd,
    })
    expect(JSON.parse(result.stdout)).toMatchObject({ args: ARGUMENTS, cwd })
  })

  it('invokes an explicit JavaScript entry point with Node', async () => {
    const bin = await resolveBazelBinary(
      launcher,
      getBazelEnvironment({ PATH: '' }),
      cwd,
    )
    const result = await spawnBazel(bin, ARGUMENTS, {
      cwd,
      env: { SOCKET_BAZEL_LITERAL: 'from supplied environment' },
    })
    expect(JSON.parse(result.stdout)).toEqual({
      args: ARGUMENTS,
      cwd,
      marker: 'from supplied environment',
    })
  })

  it('runs a launcher generated by npm cmd-shim', async () => {
    writeFileSync(launcher, `#!/usr/bin/env node\n${LAUNCHER}`)
    const shim = path.join(cwd, 'bazelisk')
    await cmdShim(launcher, shim)
    const bin = await resolveBazelBinary(
      process.platform === 'win32' ? `${shim}.cmd` : shim,
      getBazelEnvironment(),
      cwd,
    )
    const result = await spawnBazel(bin, ARGUMENTS, { cwd })
    expect(JSON.parse(result.stdout)).toMatchObject({ args: ARGUMENTS, cwd })
  })

  for (const extension of ['cmd', 'bat']) {
    it.skipIf(process.platform !== 'win32')(
      `preserves arguments through an explicit ${extension} launcher outside PATH`,
      async () => {
        const wrapper = path.join(cwd, `outside PATH.${extension}`)
        writeFileSync(
          wrapper,
          `@echo off\r\n"${process.execPath}" "${launcher}" %*\r\n`,
        )
        const bin = await resolveBazelBinary(
          wrapper,
          getBazelEnvironment({ PATH: cwd }),
          cwd,
        )
        const result = await spawnBazel(bin, ARGUMENTS, {
          cwd,
          env: { SOCKET_BAZEL_LITERAL: 'must not expand' },
        })
        expect(JSON.parse(result.stdout)).toEqual({
          args: ARGUMENTS,
          cwd,
          marker: 'must not expand',
        })
      },
    )
  }

  it('explains which Windows launchers can use an unmapped batch wrapper', async () => {
    const simulated = Object.create(process) as NodeJS.Process
    Object.defineProperty(simulated, 'platform', { value: 'win32' })
    vi.stubGlobal('process', simulated)
    try {
      const powershell = path.join(cwd, 'bazel.ps1')
      const batch = path.join(cwd, 'bazel.cmd')
      writeFileSync(powershell, 'Write-Output demo')
      writeFileSync(batch, '@echo demo')
      expect(() => resolveBazelExecutable(powershell)).toThrow(
        'PowerShell Bazel launcher could not be resolved',
      )
      expect(resolveBazelExecutable(batch)).toBe(batch)
      await expect(
        spawnBazel(batch, ['query', 'line1\nline2'], { cwd }),
      ).rejects.toThrow('cannot accept arguments containing newlines')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('preserves a Windows launcher resolution error other than a missing shim', () => {
    writeFileSync(path.join(cwd, 'bazel.cmd'), '@echo fixture')
    const simulated = Object.create(process, { platform: { value: 'win32' } })
    vi.stubGlobal('process', simulated)
    const error = Object.assign(new Error('Cannot read launcher'), {
      code: 'EACCES',
    })
    const resolve = vi
      .spyOn(bin, 'resolveBinPathSync')
      .mockImplementationOnce(() => {
        throw error
      })
    try {
      expect(() => resolveBazelExecutable(path.join(cwd, 'bazel.cmd'))).toThrow(
        error,
      )
    } finally {
      resolve.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it.skipIf(process.platform === 'win32')(
    'keeps a timeout result when the launcher handles SIGTERM and exits cleanly',
    async () => {
      const script = [
        "process.on('SIGTERM', () => process.exit(0));",
        'setInterval(() => {}, 1000);',
      ].join(' ')
      await expect(
        spawnBazel(process.execPath, ['-e', script], {
          cwd,
          timeout: 800,
        }),
      ).rejects.toMatchObject({
        message: 'Bazel did not finish within 800ms',
        cause: expect.objectContaining({ code: 0 }),
      })
    },
  )

  it.skipIf(process.platform === 'win32')(
    'still times out if signaling the process group fails',
    async () => {
      const kill = process.kill.bind(process)
      const signal = vi
        .spyOn(process, 'kill')
        .mockImplementation((pid, value) => {
          if (pid < 0) {
            throw Object.assign(new Error('Cannot signal group'), {
              code: 'EPERM',
            })
          }
          return kill(pid, value)
        })
      try {
        await expect(
          spawnBazel(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
            cwd,
            timeout: 75,
          }),
        ).rejects.toBeInstanceOf(BazelTimeoutError)
        expect(signal).toHaveBeenCalledWith(expect.any(Number), 'SIGTERM')
      } finally {
        signal.mockRestore()
      }
    },
  )

  it.skipIf(process.platform === 'win32')(
    'aborts the launcher after the Windows tree terminator exits unsuccessfully',
    async () => {
      const controller = new AbortController()
      const argsFile = path.join(cwd, 'taskkill-args')
      const terminator = path.join(cwd, 'taskkill')
      writeFileSync(
        terminator,
        '#!/bin/sh\nprintf "%s\\n" "$@" > "$SOCKET_TASKKILL_ARGS"\nexit 1\n',
        { mode: 0o755 },
      )
      vi.stubEnv('PATH', `${cwd}${path.delimiter}${process.env.PATH ?? ''}`)
      vi.stubEnv('SOCKET_TASKKILL_ARGS', argsFile)
      const simulated = Object.create(process, {
        platform: { value: 'win32' },
      })
      vi.stubGlobal('process', simulated)
      try {
        const result = spawnBazel(
          process.execPath,
          ['-e', 'setInterval(() => {}, 1000)'],
          { cwd, signal: controller.signal },
        )
        controller.abort()
        await expect(result).rejects.toMatchObject({ name: 'AbortError' })
        expect(readFileSync(argsFile, 'utf8').trim().split('\n')).toEqual([
          '/pid',
          expect.stringMatching(/^\d+$/u),
          '/t',
          '/f',
        ])
      } finally {
        vi.unstubAllGlobals()
        vi.unstubAllEnvs()
      }
    },
  )

  it('normalizes Windows environment key casing', () => {
    const env = getBazelEnvironment(
      { Path: 'supplied path', PATH: 'last value' },
      'win32',
    )
    const keys = Object.keys(env).filter(key => key.toLowerCase() === 'path')
    expect(keys).toHaveLength(1)
    const key = keys[0]
    expect(key && env[key]).toBe('last value')
  })

  function writeServerLauncher(
    installBase: string,
    outputBase: string,
  ): string {
    const record = path.join(cwd, 'server.jsonl')
    writeFileSync(
      launcher,
      `const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ args, cwd: process.cwd(), marker: process.env.SOCKET_BAZEL_LITERAL }) + '\\n')
if (args.includes('info')) { process.stdout.write(${JSON.stringify(`install_base: ${installBase}\noutput_base: ${outputBase}\n`)}) }
`,
    )
    return record
  }

  function makeServerRoot(): { root: string; installBase: string } {
    const root = makeBazelOutputUserRoot(
      getBazelEnvironment({ SOCKET_BAZEL_OUTPUT_ROOT: cwd }),
      cwd,
    )
    const installBase = path.join(root, 'install', 'hash')
    mkdirSync(installBase, { recursive: true })
    return { root, installBase }
  }

  it('shuts down its own server with the same workspace, startup flags, and environment', async () => {
    const { installBase, root } = makeServerRoot()
    const outputBase = path.join(root, 'workspace hash')
    mkdirSync(outputBase)
    const record = writeServerLauncher(installBase, outputBase)
    const startupFlags = [
      `--bazelrc=${path.join(cwd, 'custom rc')}`,
      `--output_user_root=${root}`,
    ]
    await shutDownBazelServer(
      {
        bin: launcher,
        cwd,
        invocationFlags: [],
        outputUserRoot: root,
        bazelRc: path.join(cwd, 'custom rc'),
        env: { SOCKET_BAZEL_LITERAL: 'shutdown environment' },
      },
      AbortSignal.timeout(30_000),
    )
    expect(readServerCalls(record)).toEqual([
      {
        args: [...startupFlags, 'info', 'install_base', 'output_base'],
        cwd,
        marker: 'shutdown environment',
      },
      {
        args: [...startupFlags, 'shutdown'],
        cwd,
        marker: 'shutdown environment',
      },
    ])
    expect(await removeBazelTempdir(root)).toBe(true)
  })

  it('shuts down the server it started in an explicit output base', async () => {
    const { installBase, root } = makeServerRoot()
    const callerOutputBase = path.join(cwd, 'caller cache')
    mkdirSync(callerOutputBase)
    const record = writeServerLauncher(installBase, callerOutputBase)
    await shutDownBazelServer(
      {
        bin: launcher,
        cwd,
        invocationFlags: [],
        outputUserRoot: root,
        bazelOutputBase: callerOutputBase,
      },
      AbortSignal.timeout(30_000),
    )
    expect(readServerCalls(record)).toEqual([
      expect.objectContaining({
        args: expect.arrayContaining(['info', 'install_base', 'output_base']),
      }),
      expect.objectContaining({
        args: [
          `--output_user_root=${root}`,
          `--output_base=${callerOutputBase}`,
          'shutdown',
        ],
      }),
    ])
  })

  it('leaves a server selected by an rc install and output base alone', async () => {
    const { root } = makeServerRoot()
    const callerInstallBase = path.join(cwd, 'caller install base')
    const callerOutputBase = path.join(cwd, 'caller output base')
    mkdirSync(callerInstallBase)
    mkdirSync(callerOutputBase)
    const record = writeServerLauncher(callerInstallBase, callerOutputBase)
    await shutDownBazelServer(
      {
        bin: launcher,
        cwd,
        invocationFlags: [],
        outputUserRoot: root,
        bazelRc: path.join(cwd, 'custom rc'),
      },
      AbortSignal.timeout(30_000),
    )
    expect(readServerCalls(record)).toEqual([
      expect.objectContaining({
        args: expect.arrayContaining(['info', 'install_base', 'output_base']),
      }),
    ])
  })

  it('stops its own server when Bazel cannot report its bases', async () => {
    const { root } = makeServerRoot()
    const server = startFakeServer(path.join(root, 'workspace hash'))
    writeFileSync(launcher, 'process.exit(1)\n')
    expect(
      await cleanUpBazelOutputRoot(
        root,
        new Map([
          [
            cwd,
            { bin: launcher, cwd, invocationFlags: [], outputUserRoot: root },
          ],
        ]),
      ),
    ).toBe(true)
    expect(isAlive(server)).toBe(false)
    expect(existsSync(root)).toBe(false)
  }, 30_000)

  it('keeps the output root when its server pid files cannot be read', async () => {
    const { root } = makeServerRoot()
    mkdirSync(path.join(root, 'workspace hash', 'server', 'server.pid.txt'), {
      recursive: true,
    })
    writeFileSync(launcher, 'process.exit(1)\n')
    expect(
      await cleanUpBazelOutputRoot(
        root,
        new Map([
          [
            cwd,
            { bin: launcher, cwd, invocationFlags: [], outputUserRoot: root },
          ],
        ]),
      ),
    ).toBe(false)
    expect(existsSync(root)).toBe(true)
  })

  it('stops its own server when shutdown leaves it running', async () => {
    const { installBase, root } = makeServerRoot()
    const callerOutputBase = path.join(cwd, 'caller cache')
    const server = startFakeServer(callerOutputBase)
    writeServerLauncher(installBase, callerOutputBase)
    expect(
      await cleanUpBazelOutputRoot(
        root,
        new Map([
          [
            cwd,
            {
              bin: launcher,
              cwd,
              invocationFlags: [],
              outputUserRoot: root,
              bazelOutputBase: callerOutputBase,
            },
          ],
        ]),
      ),
    ).toBe(true)
    expect(isAlive(server)).toBe(false)
    expect(existsSync(root)).toBe(false)
  }, 30_000)

  it('leaves a server in a caller output base running', async () => {
    const { root } = makeServerRoot()
    const callerInstallBase = path.join(cwd, 'caller install base')
    const callerOutputBase = path.join(cwd, 'caller output base')
    mkdirSync(callerInstallBase)
    const server = startFakeServer(callerOutputBase)
    writeServerLauncher(callerInstallBase, callerOutputBase)
    expect(
      await cleanUpBazelOutputRoot(
        root,
        new Map([
          [
            cwd,
            { bin: launcher, cwd, invocationFlags: [], outputUserRoot: root },
          ],
        ]),
      ),
    ).toBe(true)
    expect(isAlive(server)).toBe(true)
    expect(existsSync(root)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'removes read-only directories without changing linked user data',
    async () => {
      const root = makeBazelOutputUserRoot(
        getBazelEnvironment({ SOCKET_BAZEL_OUTPUT_ROOT: cwd }),
        cwd,
      )
      const readonly = path.join(root, 'read-only repository')
      mkdirSync(readonly)
      writeFileSync(path.join(readonly, 'data'), 'owned')
      const userDirectory = path.join(cwd, 'user files')
      mkdirSync(userDirectory)
      writeFileSync(path.join(userDirectory, 'keep'), 'user data')
      chmodSync(userDirectory, 0o750)
      symlinkSync(userDirectory, path.join(readonly, 'user link'))
      const child = path.join(readonly, 'nested checkout')
      mkdirSync(child)
      writeFileSync(path.join(child, 'artifact'), 'owned nested file')
      chmodSync(child, 0o500)
      chmodSync(readonly, 0o500)
      const denied = Object.assign(new Error('permission denied'), {
        code: 'EACCES',
      })
      const remove = vi.spyOn(fs, 'rm').mockRejectedValueOnce(denied)
      try {
        expect(await removeBazelTempdir(root)).toBe(true)
      } finally {
        remove.mockRestore()
      }
      expect(readFileSync(path.join(userDirectory, 'keep'), 'utf8')).toBe(
        'user data',
      )
      expect(statSync(userDirectory).mode & 0o777).toBe(0o750)
    },
  )

  it('treats a concurrently removed output root as a successful cleanup', async () => {
    const root = makeBazelOutputUserRoot({ SOCKET_BAZEL_OUTPUT_ROOT: cwd }, cwd)
    const denied = Object.assign(new Error('permission denied'), {
      code: 'EPERM',
    })
    const remove = vi.spyOn(fs, 'rm').mockImplementationOnce(async () => {
      await rmAsync(root, { recursive: true, force: true })
      throw denied
    })
    try {
      await expect(removeBazelTempdir(root)).resolves.toBe(true)
      expect(existsSync(root)).toBe(false)
    } finally {
      remove.mockRestore()
    }
  })

  it('keeps the temporary output and reports a cleanup failure when deletion fails', async () => {
    const dir = makeBazelOutputUserRoot({ SOCKET_BAZEL_OUTPUT_ROOT: cwd }, cwd)
    const failure = Object.assign(new Error('device busy'), { code: 'EBUSY' })
    const rm = vi.spyOn(fs, 'rm').mockRejectedValueOnce(failure)
    const warn = vi.spyOn(logger, 'warn').mockReturnValue(logger)
    try {
      await expect(removeBazelTempdir(dir)).resolves.toBe(false)
      expect(existsSync(dir)).toBe(true)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('device busy'))
    } finally {
      rm.mockRestore()
      warn.mockRestore()
    }
  })

  it('does not chmod a file that replaced the output directory before retry', async () => {
    const root = makeBazelOutputUserRoot({ SOCKET_BAZEL_OUTPUT_ROOT: cwd }, cwd)
    const denied = Object.assign(new Error('permission denied'), {
      code: 'EPERM',
    })
    const remove = vi.spyOn(fs, 'rm').mockImplementationOnce(async () => {
      await rmAsync(root, { recursive: true, force: true })
      writeFileSync(root, 'replacement')
      throw denied
    })
    const chmod = vi.spyOn(fs, 'chmod')
    try {
      await expect(removeBazelTempdir(root)).resolves.toBe(true)
      expect(chmod).not.toHaveBeenCalled()
      expect(existsSync(root)).toBe(false)
    } finally {
      chmod.mockRestore()
      remove.mockRestore()
    }
  })

  it('reports a failed retry when an output root cannot be inspected', async () => {
    const root = makeBazelOutputUserRoot({ SOCKET_BAZEL_OUTPUT_ROOT: cwd }, cwd)
    const failed = Object.assign(new Error('inspection failed'), {
      code: 'EIO',
    })
    const denied = Object.assign(new Error('permission denied'), {
      code: 'EPERM',
    })
    const remove = vi.spyOn(fs, 'rm').mockRejectedValueOnce(denied)
    const inspect = vi.spyOn(fs, 'lstat').mockRejectedValueOnce(failed)
    const warn = vi.spyOn(logger, 'warn').mockReturnValue(logger)
    try {
      await expect(removeBazelTempdir(root)).resolves.toBe(false)
      expect(inspect).toHaveBeenCalledWith(root)
      expect(existsSync(root)).toBe(true)
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('inspection failed'),
      )
    } finally {
      inspect.mockRestore()
      remove.mockRestore()
      warn.mockRestore()
    }
  })

  it('does not force-stop a server that exits before its shutdown check', async () => {
    const { root } = makeServerRoot()
    const output = path.join(root, 'workspace hash', 'server')
    const pid = 19_876
    mkdirSync(output, { recursive: true })
    writeFileSync(path.join(output, 'server.pid.txt'), String(pid))
    const gone = Object.assign(new Error('no such process'), { code: 'ESRCH' })
    const signal = vi
      .spyOn(process, 'kill')
      .mockImplementation(() => {
        throw gone
      })
      .mockReturnValueOnce(true)
    try {
      await expect(cleanUpBazelOutputRoot(root, new Map())).resolves.toBe(true)
      expect(signal.mock.calls).toEqual([
        [pid, 0],
        [pid, 0],
      ])
      expect(existsSync(root)).toBe(false)
    } finally {
      signal.mockRestore()
    }
  })

  it('treats an already removed output root as a successful cleanup', async () => {
    const missing = path.join(cwd, 'already removed')
    await expect(cleanUpBazelOutputRoot(missing, new Map())).resolves.toBe(true)
    expect(existsSync(missing)).toBe(false)
  })

  it('keeps an owned output root when the process cannot be stopped', async () => {
    const { root } = makeServerRoot()
    const server = startFakeServer(path.join(root, 'workspace hash'))
    const denied = Object.assign(new Error('permission denied'), {
      code: 'EPERM',
    })
    const kill = process.kill.bind(process)
    const signal = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
      if (pid === server && sig === 'SIGKILL') {
        throw denied
      }
      return kill(pid, sig)
    })
    const warn = vi.spyOn(logger, 'warn').mockReturnValue(logger)
    try {
      await expect(cleanUpBazelOutputRoot(root, new Map())).resolves.toBe(false)
      expect(existsSync(root)).toBe(true)
      expect(isAlive(server)).toBe(true)
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('permission denied'),
      )
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('server is still running'),
      )
    } finally {
      signal.mockRestore()
      warn.mockRestore()
    }
  }, 30_000)

  it('does not start a shutdown for a workspace without an owned output root', async () => {
    await expect(
      shutDownBazelServer(
        { bin: launcher, cwd, invocationFlags: [] },
        new AbortController().signal,
      ),
    ).resolves.toBeUndefined()
  })

  it('bounds a real subprocess with a timeout', async () => {
    writeFileSync(launcher, 'setInterval(() => {}, 1000)\n')
    await expect(
      spawnBazel(launcher, [], { cwd, timeout: 100 }),
    ).rejects.toBeInstanceOf(BazelTimeoutError)
  })

  it('honors an already canceled request', async () => {
    writeFileSync(launcher, 'setInterval(() => {}, 1000)\n')
    await expect(
      spawnBazel(launcher, [], { cwd, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('cancels a real subprocess', async () => {
    writeFileSync(launcher, 'setInterval(() => {}, 1000)\n')
    const controller = new AbortController()
    const result = spawnBazel(launcher, [], { cwd, signal: controller.signal })
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('stops what a launcher started when the timeout expires', async () => {
    const record = writeParentLauncher({ detached: false })
    await expireLauncherTimeout(record)
    expect(await waitForExit(readChildPid(record))).toBe(true)
  }, 30_000)

  it('stops what a launcher started when cancelled', async () => {
    const record = writeParentLauncher({ detached: false })
    const controller = new AbortController()
    const result = spawnBazel(launcher, [], { cwd, signal: controller.signal })
    await waitForFile(record)
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(await waitForExit(readChildPid(record))).toBe(true)
  })

  it('settles a timeout when an escaped process keeps the output open', async () => {
    const record = writeParentLauncher({ detached: true })
    try {
      await expireLauncherTimeout(record)
    } finally {
      if (existsSync(record)) {
        const pid = readChildPid(record)
        if (isAlive(pid)) {
          process.kill(pid, 'SIGKILL')
        }
        // Windows can report process exit before inherited handles release the cwd.
        expect(await waitForExit(pid)).toBe(true)
      }
    }
  }, 30_000)

  async function expireLauncherTimeout(record: string): Promise<void> {
    // Give the real launcher time to report its child before firing the timeout.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const result = spawnBazel(launcher, [], { cwd, timeout: 500 }).catch(
      (e: unknown) => e,
    )
    try {
      await waitForFile(record)
    } finally {
      try {
        await vi.runAllTimersAsync()
      } finally {
        vi.useRealTimers()
      }
    }
    expect(await result).toBeInstanceOf(BazelTimeoutError)
  }

  function writeParentLauncher(options: { detached: boolean }): string {
    const record = path.join(cwd, 'child.pid')
    writeFileSync(
      launcher,
      `const { spawn } = require('node:child_process')
const fs = require('node:fs')
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: ${options.detached}, stdio: 'inherit' })
const record = ${JSON.stringify(record)}
fs.writeFileSync(record + '.tmp', String(child.pid))
fs.renameSync(record + '.tmp', record)
${options.detached ? 'child.unref()' : ''}
`,
    )
    return record
  }

  function startFakeServer(outputBase: string): number {
    const server = childProcess.spawn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { detached: true, stdio: 'ignore' },
    )
    server.unref()
    const { pid } = server
    if (pid === undefined) {
      throw new Error('Fake Bazel server did not start')
    }
    servers.push(pid)
    mkdirSync(path.join(outputBase, 'server'), { recursive: true })
    writeFileSync(
      path.join(outputBase, 'server', 'server.pid.txt'),
      String(pid),
    )
    return pid
  }
})

function readChildPid(record: string): number {
  return Number(readFileSync(record, 'utf8'))
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitForExit(pid: number): Promise<boolean> {
  const deadline = Date.now() + 5_000
  while (isAlive(pid) && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await sleep(50)
  }
  return !isAlive(pid)
}

async function waitForFile(file: string): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!existsSync(file) && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await sleep(50)
  }
  if (!existsSync(file)) {
    throw new Error('Bazel test launcher did not report its child PID')
  }
}

describe('splitBazelFlags', () => {
  it('handles existing unquoted flags and CRLF', () => {
    expect(splitBazelFlags('--config=ci\r\n --keep_going')).toEqual([
      '--config=ci',
      '--keep_going',
    ])
    expect(splitBazelFlags(undefined)).toEqual([])
  })

  it('keeps quoted paths and Windows backslashes', () => {
    expect(
      splitBazelFlags(
        '--define="data=C:\\Program Files\\data\\" --config=\'Windows CI\'',
      ),
    ).toEqual([
      '--define=data=C:\\Program Files\\data\\',
      '--config=Windows CI',
    ])
  })

  it('preserves empty arguments and literal shell characters', () => {
    expect(splitBazelFlags('"" --define="x=$HOME & %PATH%"')).toEqual([
      '',
      '--define=x=$HOME & %PATH%',
    ])
  })

  it('accepts doubled quotes within a quoted value', () => {
    expect(splitBazelFlags('--define="a=""quoted"""')).toEqual([
      '--define=a="quoted"',
    ])
  })

  it('keeps apostrophes inside a value literal', () => {
    expect(
      splitBazelFlags("--action_env=GREETING=don't --define=owner=O'Brien"),
    ).toEqual(["--action_env=GREETING=don't", "--define=owner=O'Brien"])
  })

  it('reports malformed quoting', () => {
    expect(() => splitBazelFlags('--define="missing end')).toThrow(
      /unterminated quote/,
    )
  })
})
