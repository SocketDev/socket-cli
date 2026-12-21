import { Buffer } from 'node:buffer'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { describe, expect, it } from 'vitest'

import { isPath, normalizePath } from '../../../../src/utils/path.mts'

describe('path helpers', () => {
  it('recognizes relative paths, absolute paths, buffers, and file URLs', () => {
    expect(isPath('.')).toBe(true)
    expect(isPath('./src')).toBe(true)
    expect(isPath('../src')).toBe(true)
    expect(isPath('..\\src')).toBe(true)
    expect(isPath('/workspace/src')).toBe(true)
    expect(isPath(Buffer.from('./src'))).toBe(true)
    expect(isPath(pathToFileURL(path.resolve('src')))).toBe(true)
    expect(isPath('package-name')).toBe(false)
    expect(isPath('')).toBe(false)
    expect(isPath(42)).toBe(false)
    expect(isPath(null)).toBe(false)
  })

  it('normalizes repeated separators and Windows paths to forward slashes', () => {
    expect(normalizePath('\\workspace\\\\src\\file.ts')).toBe(
      '/workspace/src/file.ts',
    )
    expect(normalizePath('//workspace///src/file.ts')).toBe(
      '/workspace/src/file.ts',
    )
    expect(normalizePath(Buffer.from('src\\file.ts'))).toBe('src/file.ts')
  })

  it('preserves extended UNC prefixes while collapsing separators', () => {
    expect(normalizePath('\\\\?\\C:\\\\workspace\\src')).toBe(
      '//?/C:/workspace/src',
    )
    expect(normalizePath('\\\\.\\pipe\\socket')).toBe('//./pipe/socket')
  })

  it('normalizes empty, single-character, and URL inputs', () => {
    expect(normalizePath('')).toBe('')
    expect(normalizePath('x')).toBe('x')
    expect(normalizePath('\\')).toBe('/')
    const filepath = path.resolve('src', 'file.ts')
    expect(normalizePath(pathToFileURL(filepath))).toBe(
      filepath.split(path.sep).join('/'),
    )
  })
})
