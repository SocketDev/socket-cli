import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  EditableJson,
  getEditableJsonClass,
} from '../../../../src/utils/editable-json.mts'

describe('EditableJson file editing scenarios', () => {
  let directory = ''

  afterEach(async () => {
    if (directory) {
      await fs.rm(directory, { force: true, recursive: true })
      directory = ''
    }
  })

  async function createFile(content: string): Promise<string> {
    directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-editable-json-'),
    )
    const filepath = path.join(directory, 'config.json')
    await fs.writeFile(filepath, content)
    return filepath
  }

  it('loads JSON and retains its filename and parsed content', async () => {
    const filepath = await createFile('{\n    "enabled": true\n}\n')
    const editable = await new EditableJson<{ enabled: boolean }>().load(
      filepath,
    )

    expect(editable.path).toBe(filepath)
    expect(editable.filename).toBe(filepath)
    expect(editable.content).toMatchObject({ enabled: true })
    expect(editable.willSave()).toBe(false)
  })

  it('creates a missing file when load is explicitly allowed to initialize it', async () => {
    directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'socket-editable-json-'),
    )
    const filepath = path.join(directory, 'new.json')
    const editable = await new EditableJson<{ mode: string }>().load(
      filepath,
      true,
    )

    expect(editable.willSave()).toBe(true)
    editable.update({ mode: 'safe' })
    expect(editable.willSave()).toBe(true)
    await expect(editable.save()).resolves.toBe(true)
    await expect(fs.readFile(filepath, 'utf8')).resolves.toBe(
      '{\n  "mode": "safe"\n}\n',
    )
  })

  it('preserves CRLF line endings and detected indentation when saving changes', async () => {
    const filepath = await createFile('{\r\n\t"enabled": true\r\n}\r\n')
    const editable = await new EditableJson<{
      enabled: boolean
      mode?: string
    }>().load(filepath)
    editable.update({ mode: 'safe' })

    await expect(editable.save()).resolves.toBe(true)
    await expect(fs.readFile(filepath, 'utf8')).resolves.toBe(
      '{\r\n\t"enabled": true,\r\n\t"mode": "safe"\r\n}\r\n',
    )
  })

  it('sorts keys only when requested and does not mutate the editable content', async () => {
    const filepath = await createFile('{}\n')
    const editable = await new EditableJson<Record<string, unknown>>().load(
      filepath,
    )
    editable.update({ zebra: 1, alpha: 2 })

    await expect(editable.save({ sort: true })).resolves.toBe(true)
    await expect(fs.readFile(filepath, 'utf8')).resolves.toBe(
      '{\n  "alpha": 2,\n  "zebra": 1\n}\n',
    )
    expect(Object.keys(editable.content)).toEqual(['zebra', 'alpha'])
  })

  it('ignores formatting differences when comparing parsed values', async () => {
    const filepath = await createFile('{"enabled":true}\n')
    const editable = await new EditableJson<{ enabled: boolean }>().load(
      filepath,
    )

    expect(editable.willSave()).toBe(true)
    expect(editable.willSave({ ignoreWhitespace: true })).toBe(false)
    await expect(editable.save({ ignoreWhitespace: true })).resolves.toBe(false)
  })

  it('writes formatting-only changes when whitespace differences are significant', async () => {
    const filepath = await createFile('{"enabled":true}\n')
    const editable = await new EditableJson<{ enabled: boolean }>().load(
      filepath,
    )
    editable.fromJSON('{\n  "enabled": true\n}\n')

    expect(editable.willSave()).toBe(true)
    expect(editable.willSave({ ignoreWhitespace: true })).toBe(false)
    await expect(editable.save()).resolves.toBe(true)
    await expect(fs.readFile(filepath, 'utf8')).resolves.toBe(
      '{\n  "enabled": true\n}\n',
    )
  })

  it('does not persist content initialized from an object', async () => {
    const editable = new EditableJson<{ enabled: boolean }>().fromContent({
      enabled: true,
    })

    expect(editable.filename).toBe('')
    expect(editable.path).toBeUndefined()
    expect(editable.willSave()).toBe(false)
    await expect(editable.save()).rejects.toThrow('No file path to save to')
  })

  it('creates a new editable instance through the class factory', () => {
    const EditableConfig = getEditableJsonClass<{ token: string }>()
    const editable = new EditableConfig().create('/tmp/config.json')

    expect(editable.filename).toBe('/tmp/config.json')
    expect(editable.content).toEqual({})
    expect(editable.willSave()).toBe(true)
  })

  it('reports invalid JSON when recovery is disabled', async () => {
    const filepath = await createFile('{broken json')
    await expect(new EditableJson().load(filepath)).rejects.toThrow()
    expect(await fs.readFile(filepath, 'utf8')).toBe('{broken json')
  })

  it('initializes an empty editable file when malformed JSON is explicitly recoverable', async () => {
    const filepath = await createFile('{broken json')

    const editable = await new EditableJson().load(filepath, true)
    expect(editable.content).toEqual({})
    expect(editable.willSave()).toBe(true)
  })

  it('waits for a newly written Windows file to become accessible', async () => {
    const filepath = await createFile('{}')
    const editable = await new EditableJson().load(filepath)
    editable.update({ active: true })
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const access = vi
      .spyOn(fs, 'access')
      .mockRejectedValueOnce(
        Object.assign(new Error('busy'), { code: 'EBUSY' }),
      )
    try {
      Object.defineProperty(process, 'platform', {
        ...platform,
        value: 'win32',
      })
      await expect(editable.save()).resolves.toBe(true)
      expect(access).toHaveBeenCalledTimes(2)
      expect(JSON.parse(await fs.readFile(filepath, 'utf8'))).toEqual({
        active: true,
      })
    } finally {
      Object.defineProperty(process, 'platform', platform)
      access.mockRestore()
    }
  })

  it('persists the update after a transient file lock', async () => {
    const filepath = await createFile('{}')
    const editable = await new EditableJson().load(filepath)
    editable.update({ mode: 'safe' })
    const write = vi
      .spyOn(fs, 'writeFile')
      .mockRejectedValueOnce(
        Object.assign(new Error('busy'), { code: 'EBUSY' }),
      )
    try {
      await expect(editable.save()).resolves.toBe(true)
      expect(write).toHaveBeenCalledTimes(2)
      expect(JSON.parse(await fs.readFile(filepath, 'utf8'))).toEqual({
        mode: 'safe',
      })
    } finally {
      write.mockRestore()
    }
  })

  it('keeps a failed update available to save after the disk is full', async () => {
    const filepath = await createFile('{}')
    const editable = await new EditableJson().load(filepath)
    editable.update({ mode: 'safe' })
    const error = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    const write = vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(error)
    try {
      await expect(editable.save()).rejects.toBe(error)
      expect(write).toHaveBeenCalledTimes(1)
      expect(editable.willSave()).toBe(true)
      expect(await fs.readFile(filepath, 'utf8')).toBe('{}')
    } finally {
      write.mockRestore()
    }
  })
})
