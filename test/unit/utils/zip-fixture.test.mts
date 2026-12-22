import { inflateRawSync } from 'node:zlib'

import { expect, it } from 'vitest'

import { zipArchive, zipEntry } from '../../utils/zip-fixture.mts'

it.each([0, 8] as const)('writes a ZIP entry with method %i', method => {
  const filename = 'node/LICENSE'
  const contents = Buffer.from('123456789')
  const { central, data } = zipEntry(filename, contents, method, 42)
  const nameLength = Buffer.byteLength(filename)
  const payload = data.subarray(30 + nameLength)

  expect(data.readUInt32LE(0)).toBe(0x04034b50)
  expect(data.readUInt16LE(8)).toBe(method)
  expect(data.readUInt32LE(14)).toBe(0xcbf43926)
  expect(data.readUInt32LE(18)).toBe(payload.length)
  expect(data.readUInt32LE(22)).toBe(contents.length)
  expect(data.readUInt16LE(26)).toBe(nameLength)
  expect(data.toString('utf8', 30, 30 + nameLength)).toBe(filename)
  expect(method === 8 ? inflateRawSync(payload) : payload).toEqual(contents)

  expect(central.readUInt32LE(0)).toBe(0x02014b50)
  expect(central.readUInt16LE(10)).toBe(method)
  expect(central.readUInt32LE(16)).toBe(0xcbf43926)
  expect(central.readUInt32LE(20)).toBe(payload.length)
  expect(central.readUInt32LE(24)).toBe(contents.length)
  expect(central.readUInt16LE(28)).toBe(nameLength)
  expect(central.readUInt32LE(42)).toBe(42)
  expect(central.toString('utf8', 46)).toBe(filename)
})

it('writes each file offset in a multi-file ZIP', () => {
  const archive = zipArchive(
    ['node.exe', Buffer.from('exe')],
    ['LICENSE', Buffer.from('license')],
  )
  const end = archive.subarray(-22)
  expect(end.readUInt32LE(0)).toBe(0x06054b50)
  expect(end.readUInt16LE(10)).toBe(2)

  const directoryOffset = end.readUInt32LE(16)
  const directory = archive.subarray(directoryOffset, -22)
  expect(end.readUInt32LE(12)).toBe(directory.length)
  expect(directory.readUInt32LE(42)).toBe(0)

  const secondEntry = directory.subarray(46 + 'node.exe'.length)
  const secondOffset = secondEntry.readUInt32LE(42)
  expect(secondOffset).toBe(30 + 'node.exe'.length + 'exe'.length)
  expect(archive.readUInt32LE(secondOffset)).toBe(0x04034b50)
})
