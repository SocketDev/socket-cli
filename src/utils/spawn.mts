import Stream from 'node:stream'

import { spawn as spawnProcess } from './spawn-platform.mts'
import { spawnSync } from './spawn-sync.mts'
import { stripAnsi } from './strings.mts'
import constants from '../constants.mts'

import type { Remap } from './objects.mts'
import type { Spinner } from './spinner.mts'
import type {
  SpawnOptions as BaseSpawnOptions,
  ChildProcess,
  IOType,
  StdioOptions,
} from 'node:child_process'

export type SpawnError = {
  args: string[] | readonly string[]
  cmd: string
  code: number
  name: 'Error'
  message: 'command failed'
  signal: AbortSignal | null
  stack: string
  stderr: string | Buffer
  stdout: string | Buffer
}
export type SpawnErrorWithOutputString = Omit<
  SpawnError,
  'stderr' | 'stdout'
> & {
  stdout: string
  stderr: string
}
export type SpawnErrorWithOutputBuffer = Omit<
  SpawnError,
  'stderr' | 'stdout'
> & {
  stdout: Buffer
  stderr: Buffer
}
export type SpawnExtra = Record<any, any>
export type SpawnStdioResult<Output = string, Extra = undefined> = {
  cmd: string
  args: string[] | readonly string[]
  code: number
  signal: AbortSignal | null
  stdout: Output
  stderr: Output
} & Extra
export type SpawnResult<Output = string, Extra = undefined> = Promise<
  SpawnStdioResult<Output, Extra>
> & { process: ChildProcess; stdin: Stream.Writable | null }
export type SpawnOptions = Remap<
  Omit<BaseSpawnOptions, 'shell' | 'windowsVerbatimArguments'> & {
    shell?: never
    windowsVerbatimArguments?: never
    spinner?: Spinner | undefined
    stdioString?: boolean | undefined
    stripAnsi?: boolean | undefined
  }
>
export type SpawnSyncOptions = Omit<SpawnOptions, 'spinner'> & {
  encoding?: BufferEncoding | 'buffer' | null | undefined
}
export interface SpawnSyncOptionsWithStringEncoding extends SpawnSyncOptions {
  encoding: BufferEncoding
}
export interface SpawnSyncOptionsWithBufferEncoding extends SpawnSyncOptions {
  encoding?: 'buffer' | null | undefined
}
export interface SpawnSyncReturns<T> {
  pid: number
  output: Array<T | null>
  stdout: T
  stderr: T
  status: number | null
  signal: NodeJS.Signals | null
  error?: Error | undefined
}
export type StdioType = IOType | 'ipc' | Array<IOType | 'ipc'>

function isSpawnError(value: unknown): value is SpawnError {
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.prototype.hasOwnProperty.call(value, 'code') &&
    typeof (value as SpawnError).code === 'number' &&
    Object.prototype.hasOwnProperty.call(value, 'cmd') &&
    typeof (value as SpawnError).cmd === 'string' &&
    Object.prototype.hasOwnProperty.call(value, 'args') &&
    Array.isArray((value as SpawnError).args)
  )
}

function isStdioType(
  stdio: StdioOptions | undefined,
  type: StdioType,
): boolean {
  return (
    stdio === type ||
    ((stdio === null || stdio === undefined) && type === 'pipe') ||
    (Array.isArray(stdio) &&
      stdio.length > 2 &&
      stdio[0] === type &&
      stdio[1] === type &&
      stdio[2] === type)
  )
}

function collectOutput(stream: NodeJS.ReadableStream | null): Buffer[] | null {
  if (!stream) {
    return null
  }
  const chunks: Buffer[] = []
  stream.on('data', (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  })
  return chunks
}

function spawn<O extends SpawnOptions = SpawnOptions>(
  cmd: string,
  args: string[] | readonly string[],
  options?: O,
  extra?: SpawnExtra,
): SpawnResult<
  O extends { stdioString: false } ? Buffer : string,
  typeof extra
> {
  const {
    spinner: activeSpinner = constants.spinner,
    stripAnsi: shouldStripAnsi = true,
    ...spawnOptions
  } = { __proto__: null, ...options }
  const { env, stdio, stdioString = true } = spawnOptions
  const wasSpinning = !!activeSpinner?.isSpinning
  const shouldStopSpinner =
    wasSpinning &&
    !isStdioType(stdio, 'ignore') &&
    !isStdioType(stdio, 'pipe') &&
    !isStdioType(stdio, 'overlapped')
  const childEnv = Object.assign(
    Object.create(null) as NodeJS.ProcessEnv,
    process.env,
    env,
  )
  const normalizedOptions = {
    signal: abortSignal,
    ...spawnOptions,
    // Let cross-spawn choose cmd.exe and quote arguments for Windows shims.
    // Never pass a command from PATH to a caller-selected shell.
    shell: false,
    env: childEnv,
  } as BaseSpawnOptions
  // A rejected command can throw before a child exists. Keep the spinner running in that case.
  const child = spawnProcess(cmd, args, normalizedOptions)
  if (shouldStopSpinner) {
    activeSpinner.stop()
  }
  const stdout = collectOutput(child.stdout)
  const stderr = collectOutput(child.stderr)
  const getOutput = (chunks: Buffer[] | null) => {
    if (!chunks) {
      return null
    }
    if (!stdioString) {
      return Buffer.concat(chunks)
    }
    if (!chunks.length) {
      return ''
    }
    const output = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks)
    const text = output.toString().trim()
    return shouldStripAnsi ? stripAnsi(text) : text
  }
  const getResult = (code: number | null, signal: NodeJS.Signals | null) => ({
    cmd,
    args,
    code,
    signal,
    stdout: getOutput(stdout),
    stderr: getOutput(stderr),
    ...extra,
  })
  const closeError = new Error('command failed')
  const pending = new Promise((resolve, reject) => {
    child.on('error', error => {
      Object.assign(error, {
        cmd,
        args,
        signal: normalizedOptions.signal ?? null,
        stdout: getOutput(stdout),
        stderr: getOutput(stderr),
        ...extra,
      })
      reject(error)
    })
    child.on('close', (code, signal) => {
      if (code || signal) {
        reject(Object.assign(closeError, getResult(code, signal)))
      } else {
        resolve(getResult(code, signal))
      }
    })
  })
  const result = shouldStopSpinner
    ? pending.finally(() => activeSpinner.start())
    : pending
  const spawnPromise = Object.assign(result, {
    process: child,
    stdin: child.stdin,
  })
  return spawnPromise as SpawnResult<
    O extends { stdioString: false } ? Buffer : string,
    typeof extra
  >
}

const abortController = new AbortController()
const abortSignal = abortController.signal
for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
  const handler = () => {
    abortController.abort(signal)
    process.removeListener(signal, handler)
    process.kill(process.pid, signal)
  }
  try {
    process.once(signal, handler)
  } catch {
    // Some signals are unavailable on Windows.
  }
}
process.once('exit', () => abortController.abort())

export { isSpawnError, isStdioType, spawn, spawnSync }
