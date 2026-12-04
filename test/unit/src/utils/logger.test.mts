import { Writable } from 'node:stream'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { LOG_SYMBOLS, Logger } from '../../../../src/utils/logger.mts'

function createCapture(): { stream: Writable; read(): string } {
  let output = ''
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      output += chunk.toString()
      callback()
    },
  })
  return { stream, read: () => output }
}

describe('Logger output scenarios', () => {
  it('prefixes every line inside nested output groups', () => {
    const stdout = createCapture()
    const stderr = createCapture()
    const logger = new Logger(stdout.stream, stderr.stream)

    logger.group('section').log('first\nsecond').group('nested').log('third')
    logger.groupEnd().log('fourth').groupEnd()

    expect(stdout.read()).toContain(
      'section\n  first\n  second\n  nested\n    third\n  fourth\n',
    )
    expect(logger.logCallCount).toBe(5)
  })

  it('supports collapsed groups with the same indentation behavior', () => {
    const stdout = createCapture()
    const logger = new Logger(stdout.stream, createCapture().stream)

    logger.groupCollapsed('details').log('nested').groupEnd()

    expect(stdout.read()).toContain('details\n  nested\n')
  })

  it('adds a newline only when the last output was not blank', () => {
    const stdout = createCapture()
    const logger = new Logger(stdout.stream, createCapture().stream)

    logger.log('message').logNewline().logNewline()

    expect(stdout.read()).toBe('message\n\n')
    expect(logger.logCallCount).toBe(2)
  })

  it('tracks error newlines independently from standard output', () => {
    const stderr = createCapture()
    const logger = new Logger(createCapture().stream, stderr.stream)

    logger.error('problem').errorNewline().errorNewline()

    expect(stderr.read()).toBe('problem\n\n')
    expect(logger.logCallCount).toBe(2)
  })

  it('routes status symbols to stderr and counts each status message', () => {
    const stdout = createCapture()
    const stderr = createCapture()
    const logger = new Logger(stdout.stream, stderr.stream)

    logger.info('details').warn('caution').fail('failure').success('complete')

    expect(stdout.read()).toBe('')
    expect(stderr.read()).toContain(`${LOG_SYMBOLS.info} details`)
    expect(stderr.read()).toContain(`${LOG_SYMBOLS.warn} caution`)
    expect(stderr.read()).toContain(`${LOG_SYMBOLS.fail} failure`)
    expect(stderr.read()).toContain(`${LOG_SYMBOLS.success} complete`)
    expect(logger.logCallCount).toBe(4)
  })

  it('preserves non-string values passed to ordinary log methods', () => {
    const stdout = createCapture()
    const logger = new Logger(stdout.stream, createCapture().stream)
    const details = { count: 2 }

    logger.log(details, 'items').error(7)

    expect(stdout.read()).toContain('{ count: 2 } items')
    expect(logger.logCallCount).toBe(2)
  })

  it('prints a symbol without a message when the first argument is not text', () => {
    const stderr = createCapture()
    const logger = new Logger(createCapture().stream, stderr.stream)
    logger.fail({ code: 'E_FAIL' })

    expect(stderr.read()).toContain(`${LOG_SYMBOLS.fail}  { code: 'E_FAIL' }`)
    expect(logger.logCallCount).toBe(1)
  })

  it('runs task callbacks after printing their task name', () => {
    const stdout = createCapture()
    const logger = new Logger(stdout.stream, createCapture().stream)
    const result = logger.createTask('refresh cache').run(() => 42)

    expect(result).toBe(42)
    expect(stdout.read()).toContain('refresh cache')
    expect(logger.logCallCount).toBe(1)
  })

  it('returns the logger from chaining and resets indentation explicitly', () => {
    const stdout = createCapture()
    const logger = new Logger(stdout.stream, createCapture().stream)

    expect(logger.indent(2)).toBe(logger)
    expect(logger.dedent()).toBe(logger)
    expect(logger.resetIndent()).toBe(logger)
    logger.log('root')
    expect(stdout.read()).toContain('root')
  })

  it('counts failed assertions but not successful assertions', () => {
    const stderr = createCapture()
    const logger = new Logger(createCapture().stream, stderr.stream)

    logger.assert(true, 'valid').assert(false, 'invalid')

    expect(logger.logCallCount).toBe(2)
    expect(stderr.read()).toContain('Assertion failed: invalid')
  })

  it('counts console inspection and timing methods', () => {
    const logger = new Logger(createCapture().stream, createCapture().stream)

    logger
      .clear()
      .count('requests')
      .countReset('requests')
      .debug('debug')
      .dir({ enabled: true })
      .dirxml('node')
      .table([{ id: 1 }])
      .time('work')
      .timeLog('work')
      .timeEnd('work')
      .trace('trace')

    expect(logger.logCallCount).toBeGreaterThanOrEqual(10)
  })
})

describe('Windows terminal symbol detection', () => {
  const originalPlatform = process.platform
  const originalEnvironment = { ...process.env }

  afterEach(() => {
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: originalPlatform,
    })
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnvironment)) {
        delete process.env[key]
      }
    }
    Object.assign(process.env, originalEnvironment)
    vi.resetModules()
  })

  it.each([
    ['Windows Terminal', { WT_SESSION: '1' }],
    ['Terminus Sublime marker', { TERMINUS_SUBLIME: '1' }],
    ['Cmder task', { ConEmuTask: '{cmd::Cmder}' }],
    ['Terminus Sublime program', { TERM_PROGRAM: 'Terminus-Sublime' }],
    ['VS Code terminal', { TERM_PROGRAM: 'vscode' }],
    ['256 color xterm', { TERM: 'xterm-256color' }],
    ['Alacritty', { TERM: 'alacritty' }],
    ['Unicode rxvt', { TERM: 'rxvt-unicode' }],
    ['256 color Unicode rxvt', { TERM: 'rxvt-unicode-256color' }],
    ['JetBrains terminal', { TERMINAL_EMULATOR: 'JetBrains-JediTerm' }],
  ])('uses Unicode status symbols for %s', async (_terminal, environment) => {
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: 'win32',
    })
    for (const key of Object.keys(process.env)) {
      delete process.env[key]
    }
    Object.assign(process.env, environment)
    vi.resetModules()

    const { LOG_SYMBOLS } = await import('../../../../src/utils/logger.mts')

    expect(LOG_SYMBOLS.fail).toContain('✖')
  })

  it('uses ASCII status symbols on Windows terminals without Unicode support', async () => {
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: 'win32',
    })
    for (const key of Object.keys(process.env)) {
      delete process.env[key]
    }
    vi.resetModules()

    const { LOG_SYMBOLS } = await import('../../../../src/utils/logger.mts')

    expect(LOG_SYMBOLS.fail).toContain('×')
  })
})
