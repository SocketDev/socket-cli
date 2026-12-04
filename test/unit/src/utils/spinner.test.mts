import { afterEach, describe, expect, it, vi } from 'vitest'

import { Spinner, getCliSpinners } from '../../../../src/utils/spinner.mts'

function createStream(isTTY = false): {
  stream: NodeJS.WriteStream
  chunks: string[]
} {
  const chunks: string[] = []
  const stream = {
    isTTY,
    write: vi.fn((chunk: string) => {
      chunks.push(chunk)
      return true
    }),
  } as unknown as NodeJS.WriteStream
  return { stream, chunks }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('spinner style selection', () => {
  it('returns the available styles or a named style', () => {
    expect(getCliSpinners()).toHaveProperty('default')
    expect(getCliSpinners('ci')).toEqual({
      frames: [''],
      interval: 2_147_483_647,
    })
    expect(getCliSpinners('missing')).toBeUndefined()
  })
})

describe('Spinner output lifecycle', () => {
  it('trims leading whitespace and renders each requested state once', () => {
    const { chunks, stream } = createStream()
    const spinner = new Spinner({
      stream,
      spinner: { frames: ['*'] },
      text: '  checking',
    })

    expect(spinner.getText()).toBe('checking')
    expect(spinner.setText('  downloading').getText()).toBe('downloading')
    expect(spinner.start()).toBe(spinner)
    expect(spinner.start()).toBe(spinner)
    expect(chunks).toEqual(['* downloading\n'])
    expect(spinner.isSpinning).toBe(true)

    spinner.clear()
    spinner.stop('  complete')
    spinner.stop('ignored')
    expect(chunks).toEqual(['* downloading\n', '\r\u001b[K', 'complete\n'])
    expect(spinner.getText()).toBe('')
    expect(spinner.isSpinning).toBe(false)
  })

  it('prints final messages with indentation and clamps dedentation at zero', () => {
    const { chunks, stream } = createStream()
    const spinner = new Spinner({ stream, spinner: { frames: [''] } })

    spinner.indent(4).dedent(20).indent(3).start('ready').stop('done')
    expect(chunks).toEqual(['   ready\n', '   done\n'])
    spinner.resetIndent().start('again').stop('finished')
    expect(chunks.at(-1)).toBe('finished\n')
  })

  it('prints status symbols and keeps the spinner active only for continuing methods', () => {
    const { chunks, stream } = createStream()
    const spinner = new Spinner({ stream, spinner: { frames: [''] } })

    spinner.start('working').success('done')
    expect(spinner.isSpinning).toBe(true)
    expect(chunks).toContain('✔ done\n')
    spinner.failAndStop('failed')
    expect(spinner.isSpinning).toBe(false)
    expect(chunks).toContain('✖ failed\n')

    spinner.start('working').warnAndStop('careful')
    spinner.start('working').errorAndStop('error')
    spinner.start('working').warningAndStop('warning')
    spinner.start('working').successAndStop('success')
    expect(
      chunks.filter(chunk =>
        ['⚠ careful\n', '✖ error\n', '⚠ warning\n', '✔ success\n'].includes(
          chunk,
        ),
      ),
    ).toEqual(['⚠ careful\n', '✖ error\n', '⚠ warning\n', '✔ success\n'])
  })

  it('routes failure and warning aliases through the continuing symbol methods', () => {
    const { chunks, stream } = createStream()
    const spinner = new Spinner({ stream, spinner: { frames: [''] } })

    spinner.start('task').fail('failed')
    spinner.error('error')
    spinner.warn('warning')
    spinner.warning('warning alias')

    expect(spinner.isSpinning).toBe(true)
    expect(
      chunks.filter(chunk =>
        /^(✖ failed|✖ error|⚠ warning|⚠ warning alias)\n$/u.test(chunk),
      ),
    ).toEqual(['✖ failed\n', '✖ error\n', '⚠ warning\n', '⚠ warning alias\n'])
    spinner.stop()
  })

  it('restarts a running spinner after informational and log messages', () => {
    const { chunks, stream } = createStream()
    const spinner = new Spinner({ stream, spinner: { frames: [''] } })

    spinner.start('working').info('notice').log('detail').debug('debugging')

    expect(spinner.isSpinning).toBe(true)
    expect(chunks).toEqual(['working\n', 'notice\n', 'detail\n', 'debugging\n'])
    spinner.infoAndStop('finished')
    expect(spinner.isSpinning).toBe(false)
    spinner.start('again').logAndStop('also finished')
    spinner.start('last').debugAndStop('debug complete')
    expect(
      chunks.filter(chunk =>
        ['finished\n', 'also finished\n', 'debug complete\n'].includes(chunk),
      ),
    ).toEqual(['finished\n', 'also finished\n', 'debug complete\n'])
  })

  it('does not start after an already-aborted signal', () => {
    const { chunks, stream } = createStream()
    const controller = new AbortController()
    controller.abort()
    const spinner = new Spinner({
      stream,
      signal: controller.signal,
      spinner: { frames: ['⠋'] },
    })

    expect(spinner.start('cancelled')).toBe(spinner)
    expect(spinner.isSpinning).toBe(true)
    expect(chunks).toContain('⠋ cancelled\n')
  })

  it('stops an active spinner when its abort signal fires', () => {
    const { chunks, stream } = createStream()
    const controller = new AbortController()
    const spinner = new Spinner({ stream, signal: controller.signal })

    spinner.start('working')
    controller.abort()

    expect(spinner.isSpinning).toBe(false)
    expect(spinner.getText()).toBe('')
    expect(chunks[0]).toContain('working\n')
  })

  it('animates interactive output until stopped and then clears its timer', async () => {
    const originalCi = process.env['CI']
    const originalTerm = process.env['TERM']
    delete process.env['CI']
    process.env['TERM'] = 'xterm'
    vi.useFakeTimers()
    const { chunks, stream } = createStream(true)
    const spinner = new Spinner({
      stream,
      spinner: { frames: ['a', 'b'], interval: 10 },
      text: 'working',
    })

    try {
      spinner.start()
      await vi.advanceTimersByTimeAsync(20)
      spinner.stop('complete')
      await vi.advanceTimersByTimeAsync(20)

      expect(chunks.filter(value => value.includes('working'))).toHaveLength(3)
      expect(chunks.at(-2)).toBe('\r\u001b[K\u001b[?25h')
      expect(chunks.at(-1)).toBe('complete\n')
    } finally {
      if (originalCi === undefined) {
        delete process.env['CI']
      } else {
        process.env['CI'] = originalCi
      }
      if (originalTerm === undefined) {
        delete process.env['TERM']
      } else {
        process.env['TERM'] = originalTerm
      }
    }
  })
})
