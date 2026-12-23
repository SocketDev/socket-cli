import { crc32, deflateRawSync } from 'node:zlib'

export function zipEntry(
  name: string,
  bytes: Buffer,
  method: 0 | 8,
  offset: number,
) {
  const compressed = method === 0 ? bytes : deflateRawSync(bytes)
  const checksum = crc32(bytes)
  const nameBytes = Buffer.from(name)
  const local = Buffer.alloc(30 + nameBytes.length)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(method, 8)
  local.writeUInt32LE(checksum, 14)
  local.writeUInt32LE(compressed.length, 18)
  local.writeUInt32LE(bytes.length, 22)
  local.writeUInt16LE(nameBytes.length, 26)
  nameBytes.copy(local, 30)
  const central = Buffer.alloc(46 + nameBytes.length)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(method, 10)
  central.writeUInt32LE(checksum, 16)
  central.writeUInt32LE(compressed.length, 20)
  central.writeUInt32LE(bytes.length, 24)
  central.writeUInt16LE(nameBytes.length, 28)
  central.writeUInt32LE(0x80000000, 38)
  central.writeUInt32LE(offset, 42)
  nameBytes.copy(central, 46)
  return { data: Buffer.concat([local, compressed]), central }
}

export function zipArchive(
  ...entries: Array<[name: string, bytes: Buffer, method?: 0 | 8]>
): Buffer {
  const files: Buffer[] = []
  const centralEntries: Buffer[] = []
  let centralOffset = 0
  for (const [name, bytes, method = 0] of entries) {
    const { central, data } = zipEntry(name, bytes, method, centralOffset)
    files.push(data)
    centralEntries.push(central)
    centralOffset += data.length
  }
  const directory = Buffer.concat(centralEntries)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(centralOffset, 16)
  return Buffer.concat([...files, directory, end])
}
