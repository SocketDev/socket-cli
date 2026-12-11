import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deflateRawSync, gzipSync } from 'node:zlib'

import { describe, expect, it, vi } from 'vitest'

const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }))

vi.mock('node:child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFileSync,
}))

import {
  UV_PINS,
  readTarExecutable,
  readZipExecutable,
  stageUv,
  validateBinary,
} from '../../../../../src/sea/stage/uv.mts'

const tarExecutable = 'uv-x86_64-unknown-linux-gnu/uv'
const zipExecutable = 'uv-x86_64-pc-windows-msvc/uv.exe'

const fetchCachedBytes = async (
  _url: string,
  _options: unknown,
  fetchBytes: () => Promise<Buffer>,
): Promise<Buffer> => await fetchBytes()

const unexpectedFetch = async (): Promise<Buffer> => {
  throw new Error('download should not run')
}

function tarEntry(
  name: string,
  bytes: Buffer,
  type = '0',
  declaredSize = bytes.length.toString(8),
): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100)
  header.write('0000644\0', 100, 8)
  header.write('0000000\0', 108, 8)
  header.write('0000000\0', 116, 8)
  header.write(declaredSize.padStart(11, '0') + '\0', 124, 12)
  header.write('00000000000\0', 136, 12)
  header.fill(0x20, 148, 156)
  header[156] = type.charCodeAt(0)
  header.write('ustar\0', 257, 6)
  let checksum = 0
  for (const byte of header) {
    checksum += byte
  }
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8)
  const paddedBytes = Buffer.alloc(Math.ceil(bytes.length / 512) * 512)
  bytes.copy(paddedBytes)
  return Buffer.concat([header, paddedBytes])
}

function tarArchive(...entries: Buffer[]): Buffer {
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]))
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function zipEntry(name: string, bytes: Buffer, method: 0 | 8 = 0): Buffer {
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
  nameBytes.copy(central, 46)
  const centralOffset = local.length + compressed.length
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(centralOffset, 16)
  return Buffer.concat([local, compressed, central, end])
}

describe('uv tar archive executable validation', () => {
  it('extracts the pinned regular executable from a valid tarball', () => {
    const executable = Buffer.from('uv binary payload')
    expect(
      readTarExecutable(
        tarArchive(tarEntry(tarExecutable, executable)),
        tarExecutable,
      ),
    ).toEqual(executable)
  })

  it('rejects corrupt gzip data before parsing tar entries', () => {
    expect(() =>
      readTarExecutable(Buffer.from('not gzip'), tarExecutable),
    ).toThrow('not a valid bounded gzip archive')
  })

  it('rejects unsafe entry paths before extracting files', () => {
    const unsafeArchive = tarArchive(
      tarEntry('../outside/uv', Buffer.from('x')),
    )
    expect(() => readTarExecutable(unsafeArchive, tarExecutable)).toThrow(
      'unsafe path',
    )
  })

  it('rejects a tar entry with a corrupt header checksum', () => {
    const archive = tarEntry(tarExecutable, Buffer.from('uv'))
    archive[0] ^= 1
    expect(() => readTarExecutable(tarArchive(archive), tarExecutable)).toThrow(
      'invalid tar header checksum',
    )
  })

  it('rejects an executable entry that is encoded as a symbolic link', () => {
    const archive = tarArchive(
      tarEntry(tarExecutable, Buffer.from('target'), '2'),
    )
    expect(() => readTarExecutable(archive, tarExecutable)).toThrow(
      'duplicated or is not a regular file',
    )
  })

  it('rejects ordinary files outside the pinned executable and uvx entries', () => {
    const archive = tarArchive(
      tarEntry('uv-x86_64-unknown-linux-gnu/readme', Buffer.from('x')),
    )
    expect(() => readTarExecutable(archive, tarExecutable)).toThrow(
      'unexpected entry',
    )
  })

  it('rejects a package root encoded as a file instead of a directory', () => {
    const archive = tarArchive(
      tarEntry('uv-x86_64-unknown-linux-gnu/', Buffer.from('wrong type')),
    )
    expect(() => readTarExecutable(archive, tarExecutable)).toThrow(
      'unsupported entry type',
    )
  })

  it('reports a missing executable when the archive only contains its directory', () => {
    const directory = 'uv-x86_64-unknown-linux-gnu/'
    const archive = tarArchive(tarEntry(directory, Buffer.alloc(0), '5'))
    expect(() => readTarExecutable(archive, tarExecutable)).toThrow(
      `missing its expected executable ${tarExecutable}`,
    )
  })

  it('rejects a directory entry whose name is outside the pinned archive root', () => {
    const archive = tarArchive(tarEntry('unrelated/', Buffer.alloc(0), '5'))
    expect(() => readTarExecutable(archive, tarExecutable)).toThrow(
      'unexpected entry',
    )
  })

  it('accepts the expected directory and companion uvx file entries', () => {
    const directory = 'uv-x86_64-unknown-linux-gnu/'
    const archive = tarArchive(
      tarEntry(directory, Buffer.alloc(0), '5'),
      tarEntry('uv-x86_64-unknown-linux-gnu/uvx', Buffer.from('companion')),
      tarEntry(tarExecutable, Buffer.from('uv binary')),
    )
    expect(readTarExecutable(archive, tarExecutable)).toEqual(
      Buffer.from('uv binary'),
    )
  })

  it('rejects duplicate executables and non-regular uvx entries', () => {
    const duplicate = tarArchive(
      tarEntry(tarExecutable, Buffer.from('first')),
      tarEntry(tarExecutable, Buffer.from('second')),
    )
    expect(() => readTarExecutable(duplicate, tarExecutable)).toThrow(
      'duplicated or is not a regular file',
    )

    const invalidCompanion = tarArchive(
      tarEntry('uv-x86_64-unknown-linux-gnu/uvx', Buffer.from('target'), '2'),
      tarEntry(tarExecutable, Buffer.from('uv')),
    )
    expect(() => readTarExecutable(invalidCompanion, tarExecutable)).toThrow(
      'uvx entry is not a regular file',
    )
  })

  it('rejects an entry larger than the permitted expanded payload', () => {
    const archive = tarArchive(
      tarEntry(
        tarExecutable,
        Buffer.alloc(0),
        '0',
        (129 * 1024 * 1024).toString(8),
      ),
    )
    expect(() => readTarExecutable(archive, tarExecutable)).toThrow(
      'invalid size',
    )
  })

  it('rejects malformed sizes, truncated payloads, and unsupported special entries', () => {
    const truncated = tarEntry(tarExecutable, Buffer.from('uv'))
    truncated.fill(0, 512)
    expect(() =>
      readTarExecutable(gzipSync(truncated.subarray(0, 512)), tarExecutable),
    ).toThrow('truncated')

    const special = tarArchive(
      tarEntry('uv-x86_64-unknown-linux-gnu/uvx', Buffer.from('x'), '2'),
    )
    expect(() => readTarExecutable(special, tarExecutable)).toThrow(
      'uvx entry is not a regular file',
    )
  })
})

describe('uv ZIP archive executable validation', () => {
  it('extracts stored and deflated pinned Windows executables', () => {
    const executable = Buffer.from('uv windows payload')
    for (const method of [0, 8] as const) {
      expect(
        readZipExecutable(
          zipEntry(zipExecutable, executable, method),
          zipExecutable,
        ),
      ).toEqual(executable)
    }
  })

  it('rejects archives without an end-of-directory record', () => {
    expect(() => readZipExecutable(Buffer.alloc(30), zipExecutable)).toThrow(
      'no end-of-directory record',
    )
  })

  it('rejects a malformed ZIP end record before reading entries', () => {
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(1, 4)
    expect(() => readZipExecutable(end, zipExecutable)).toThrow(
      'unsupported or malformed ZIP layout',
    )
  })

  it('rejects unsafe paths listed in the ZIP central directory', () => {
    const archive = zipEntry('../outside/uv.exe', Buffer.from('uv'))
    expect(() => readZipExecutable(archive, zipExecutable)).toThrow(
      'unsafe path',
    )
  })

  it('rejects payload bytes that do not match the ZIP checksum', () => {
    const archive = zipEntry(zipExecutable, Buffer.from('uv'))
    archive[30 + Buffer.byteLength(zipExecutable)] ^= 1
    expect(() => readZipExecutable(archive, zipExecutable)).toThrow(
      'size or CRC does not match',
    )
  })

  it('rejects encrypted executable entries', () => {
    const archive = zipEntry(zipExecutable, Buffer.from('uv'))
    const centralOffset = 30 + Buffer.byteLength(zipExecutable) + 2
    archive.writeUInt16LE(1, 6)
    archive.writeUInt16LE(1, centralOffset + 8)
    expect(() => readZipExecutable(archive, zipExecutable)).toThrow(
      'unsupported encoding',
    )
  })

  it('rejects symbolic links in the ZIP central directory', () => {
    const archive = zipEntry(zipExecutable, Buffer.from('uv'))
    const centralOffset = archive.readUInt32LE(archive.length - 6)
    archive.writeUInt32LE((0xa000 << 16) >>> 0, centralOffset + 38)
    expect(() => readZipExecutable(archive, zipExecutable)).toThrow(
      'contains a symbolic link',
    )
  })

  it('rejects ZIP entries with mismatched local headers or data outside the archive', () => {
    const mismatch = zipEntry(zipExecutable, Buffer.from('uv'))
    const centralOffset = mismatch.readUInt32LE(mismatch.length - 6)
    mismatch.writeUInt16LE(8, centralOffset + 10)
    expect(() => readZipExecutable(mismatch, zipExecutable)).toThrow(
      'local and central entry headers differ',
    )

    const outOfBounds = zipEntry(zipExecutable, Buffer.from('uv'))
    const outOfBoundsCentral = outOfBounds.readUInt32LE(outOfBounds.length - 6)
    outOfBounds.writeUInt32LE(0xfffffff0, outOfBoundsCentral + 42)
    expect(() => readZipExecutable(outOfBounds, zipExecutable)).toThrow(
      'malformed local header',
    )
  })

  it('rejects a deflated payload that cannot be safely decompressed', () => {
    const archive = zipEntry(zipExecutable, Buffer.from('uv'), 8)
    archive[30 + Buffer.byteLength(zipExecutable)] = 0xff
    expect(() => readZipExecutable(archive, zipExecutable)).toThrow(
      'could not be decompressed safely',
    )
  })

  it('rejects ZIP entries with unsupported methods, split disks, and non-regular modes', () => {
    const unsupportedMethod = zipEntry(zipExecutable, Buffer.from('uv'))
    const unsupportedCentral = unsupportedMethod.readUInt32LE(
      unsupportedMethod.length - 6,
    )
    unsupportedMethod.writeUInt16LE(12, unsupportedCentral + 10)
    expect(() => readZipExecutable(unsupportedMethod, zipExecutable)).toThrow(
      'unsupported encoding',
    )

    const splitDisk = zipEntry(zipExecutable, Buffer.from('uv'))
    const splitDiskCentral = splitDisk.readUInt32LE(splitDisk.length - 6)
    splitDisk.writeUInt16LE(1, splitDiskCentral + 34)
    expect(() => readZipExecutable(splitDisk, zipExecutable)).toThrow(
      'unsupported encoding',
    )

    const nonRegular = zipEntry(zipExecutable, Buffer.from('uv'))
    const nonRegularCentral = nonRegular.readUInt32LE(nonRegular.length - 6)
    nonRegular.writeUInt32LE((0x4000 << 16) >>> 0, nonRegularCentral + 38)
    expect(() => readZipExecutable(nonRegular, zipExecutable)).toThrow(
      'non-regular file',
    )
  })

  it('rejects malformed central directories and duplicate executable entries', () => {
    const malformedDirectory = zipEntry(zipExecutable, Buffer.from('uv'))
    const centralOffset = malformedDirectory.readUInt32LE(
      malformedDirectory.length - 6,
    )
    malformedDirectory.writeUInt32LE(0, centralOffset)
    expect(() => readZipExecutable(malformedDirectory, zipExecutable)).toThrow(
      'malformed central directory',
    )

    const entry = zipEntry(zipExecutable, Buffer.from('uv'))
    const localLength = 30 + Buffer.byteLength(zipExecutable) + 2
    const centralLength = 46 + Buffer.byteLength(zipExecutable)
    const local = entry.subarray(0, localLength)
    const central = entry.subarray(localLength, localLength + centralLength)
    const end = Buffer.from(entry.subarray(localLength + centralLength))
    const duplicateCentral = Buffer.from(central)
    const newCentralOffset = localLength * 2
    end.writeUInt16LE(2, 8)
    end.writeUInt16LE(2, 10)
    end.writeUInt32LE(central.length * 2, 12)
    end.writeUInt32LE(newCentralOffset, 16)
    const duplicate = Buffer.concat([
      local,
      local,
      central,
      duplicateCentral,
      end,
    ])
    expect(() => readZipExecutable(duplicate, zipExecutable)).toThrow(
      'executable is duplicated',
    )
  })

  it('requires the Windows executable even when the ZIP contains its companion', () => {
    expect(() =>
      readZipExecutable(
        zipEntry('uvx.exe', Buffer.from('companion')),
        zipExecutable,
      ),
    ).toThrow('missing')
  })

  it('rejects an executable whose compressed bytes overlap the central directory', () => {
    const archive = zipEntry(zipExecutable, Buffer.from('uv'))
    const central = archive.readUInt32LE(archive.length - 6)
    archive.writeUInt32LE(3, central + 20)
    expect(() => readZipExecutable(archive, zipExecutable)).toThrow(
      'data is out of bounds',
    )
  })

  it('rejects ZIP entries that are not part of the pinned uv package', () => {
    const archive = zipEntry('README.txt', Buffer.from('not the executable'))
    expect(() => readZipExecutable(archive, zipExecutable)).toThrow(
      'unexpected entry',
    )
  })

  it('rejects inconsistent ZIP central directory lengths and out-of-bounds data', () => {
    const wrongDirectoryLength = zipEntry(zipExecutable, Buffer.from('uv'))
    const centralOffset = wrongDirectoryLength.readUInt32LE(
      wrongDirectoryLength.length - 6,
    )
    wrongDirectoryLength.writeUInt32LE(1, wrongDirectoryLength.length - 10)
    expect(() =>
      readZipExecutable(wrongDirectoryLength, zipExecutable),
    ).toThrow('central directory size does not match')

    const dataOutOfBounds = zipEntry(zipExecutable, Buffer.from('uv'))
    const dataCentral = dataOutOfBounds.readUInt32LE(dataOutOfBounds.length - 6)
    dataOutOfBounds.writeUInt32LE(0xffffffff, dataCentral + 20)
    expect(() => readZipExecutable(dataOutOfBounds, zipExecutable)).toThrow(
      'unsupported encoding',
    )
  })
})

describe('uv executable platform validation', () => {
  it('accepts Linux ELF binaries for the pinned architecture', () => {
    const executable = Buffer.alloc(64)
    executable.set([0x7f, 0x45, 0x4c, 0x46])
    executable.writeUInt16LE(62, 18)
    expect(() => validateBinary(executable, 'linux-x64')).not.toThrow()
  })

  it('rejects an ELF binary built for another architecture', () => {
    const executable = Buffer.alloc(64)
    executable.set([0x7f, 0x45, 0x4c, 0x46])
    executable.writeUInt16LE(183, 18)
    expect(() => validateBinary(executable, 'linux-x64')).toThrow(
      'does not match target linux-x64',
    )
  })

  it('rejects unrecognized executable formats', () => {
    expect(() => validateBinary(Buffer.from('script'), 'darwin-arm64')).toThrow(
      'does not match target darwin-arm64',
    )
  })

  it('accepts Windows PE binaries for x64', () => {
    const executable = Buffer.alloc(80)
    executable.write('MZ', 0)
    executable.writeUInt32LE(64, 0x3c)
    executable.write('PE\0\0', 64)
    executable.writeUInt16LE(0x8664, 68)
    expect(() => validateBinary(executable, 'win32-x64')).not.toThrow()
  })

  it('accepts macOS Mach-O binaries for arm64 in either byte order', () => {
    for (const [magic, writeCpu] of [
      [0xfeedfacf, (bytes: Buffer) => bytes.writeUInt32LE(0x0100000c, 4)],
      [0xcffaedfe, (bytes: Buffer) => bytes.writeUInt32BE(0x0100000c, 4)],
    ] as const) {
      const executable = Buffer.alloc(16)
      executable.writeUInt32LE(magic, 0)
      writeCpu(executable)
      expect(() => validateBinary(executable, 'darwin-arm64')).not.toThrow()
    }
  })

  it('accepts Windows PE binaries for arm64 and rejects malformed PE headers', () => {
    const arm64 = Buffer.alloc(80)
    arm64.write('MZ', 0)
    arm64.writeUInt32LE(64, 0x3c)
    arm64.write('PE\0\0', 64)
    arm64.writeUInt16LE(0xaa64, 68)
    expect(() => validateBinary(arm64, 'win32-arm64')).not.toThrow()

    arm64.writeUInt32LE(0xfffffff0, 0x3c)
    expect(() => validateBinary(arm64, 'win32-arm64')).toThrow(
      'does not match target win32-arm64',
    )
  })

  it('accepts the pinned x64 Linux and macOS executable formats', () => {
    const linuxX64 = Buffer.alloc(64)
    linuxX64.set([0x7f, 0x45, 0x4c, 0x46])
    linuxX64.writeUInt16LE(62, 18)
    expect(() => validateBinary(linuxX64, 'linux-x64')).not.toThrow()

    const macX64 = Buffer.alloc(16)
    macX64.writeUInt32LE(0xfeedfacf, 0)
    macX64.writeUInt32LE(0x01000007, 4)
    expect(() => validateBinary(macX64, 'darwin-x64')).not.toThrow()
  })

  it('rejects binaries shorter than their platform headers', () => {
    expect(() => validateBinary(Buffer.alloc(19), 'linux-x64')).toThrow(
      'does not match target linux-x64',
    )
    expect(() => validateBinary(Buffer.alloc(63), 'win32-x64')).toThrow(
      'does not match target win32-x64',
    )
  })

  it('reports failures and mismatched output from the uv version probe', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'uv-version-probe-'))
    const executable = Buffer.alloc(16)
    executable.writeUInt32LE(0xfeedfacf, 0)
    executable.writeUInt32LE(0x0100000c, 4)
    const archive = tarArchive(
      tarEntry('uv-aarch64-apple-darwin/uv', executable),
    )
    const archiveDigest = createHash('sha256').update(archive).digest('hex')
    const pins = {
      ...UV_PINS,
      licenseFiles: [],
      targets: {
        ...UV_PINS.targets,
        'darwin-arm64': {
          archive: 'uv-aarch64-apple-darwin.tar.gz',
          sha256: archiveDigest,
          executable: 'uv-aarch64-apple-darwin/uv',
        },
      },
    }
    execFileSync.mockImplementation(() => {
      throw new Error('cannot execute binary')
    })

    try {
      await expect(
        stageUv(root, 'darwin', 'arm64', {
          pins,
          download: async () => archive,
          cachedDownload: fetchCachedBytes,
          hostPlatform: 'darwin',
          hostArch: 'arm64',
        }),
      ).rejects.toThrow('failed its build-time version probe')

      execFileSync.mockReturnValue('uv 0.0.0\n')
      await expect(
        stageUv(root, 'darwin', 'arm64', {
          pins,
          download: async () => archive,
          cachedDownload: fetchCachedBytes,
          hostPlatform: 'darwin',
          hostArch: 'arm64',
        }),
      ).rejects.toThrow('uv version mismatch')
      expect(execFileSync).toHaveBeenCalledWith(
        path.join(root, 'tools/uv/uv'),
        ['--version'],
        expect.objectContaining({ timeout: 15_000, windowsHide: true }),
      )
    } finally {
      execFileSync.mockReset()
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

describe('uv payload staging', () => {
  it('stages a verified native archive with pinned licenses and notice metadata', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'uv-stage-success-'))
    const executable = Buffer.alloc(16)
    executable.writeUInt32LE(0xfeedfacf, 0)
    executable.writeUInt32LE(0x0100000c, 4)
    const archive = tarArchive(
      tarEntry('uv-aarch64-apple-darwin/uv', executable),
    )
    const archiveDigest = createHash('sha256').update(archive).digest('hex')
    const licenseBytes = [
      Buffer.from('MIT license'),
      Buffer.from('Apache license'),
    ]
    const licenses = UV_PINS.licenseFiles.map((license, index) => ({
      ...license,
      sha256: createHash('sha256').update(licenseBytes[index]!).digest('hex'),
    }))
    const pins = {
      ...UV_PINS,
      licenseFiles: licenses,
      targets: {
        ...UV_PINS.targets,
        'darwin-arm64': {
          archive: 'uv-aarch64-apple-darwin.tar.gz',
          sha256: archiveDigest,
          executable: 'uv-aarch64-apple-darwin/uv',
        },
      },
    }
    const download = async (url: string) => {
      const licenseIndex = licenses.findIndex(license =>
        url.endsWith(license.name),
      )
      return licenseIndex === -1 ? archive : licenseBytes[licenseIndex]!
    }

    try {
      const result = await stageUv(root, 'darwin', 'arm64', {
        pins,
        download,
        cachedDownload: fetchCachedBytes,
        validateVersion: () => {},
        hostPlatform: 'darwin',
        hostArch: 'arm64',
      })
      expect(result).toMatchObject({
        target: 'darwin-arm64',
        archive: 'uv-aarch64-apple-darwin.tar.gz',
        binarySize: executable.length,
        licenseFiles: [
          { path: 'tools/uv/LICENSE-MIT', size: licenseBytes[0]!.length },
          { path: 'tools/uv/LICENSE-APACHE', size: licenseBytes[1]!.length },
        ],
        noticeDocuments: [
          expect.objectContaining({ path: 'tools/uv/LICENSE-MIT' }),
          expect.objectContaining({ path: 'tools/uv/LICENSE-APACHE' }),
        ],
      })
      expect(result.noticeObligations).toHaveLength(1)
      await expect(
        fs.readFile(path.join(root, result.binaryPath)),
      ).resolves.toEqual(executable)
      await expect(
        fs.readFile(path.join(root, result.noticeInventoryPath), 'utf8'),
      ).resolves.toContain('transitive-crate license inventory')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('reports a missing platform pin before downloading', async () => {
    await expect(
      stageUv('unused', 'linux', 'riscv64', {
        hostPlatform: 'linux',
        hostArch: 'riscv64',
        download: unexpectedFetch,
      }),
    ).rejects.toThrow('Bundled uv is unavailable for linux-riscv64')
  })

  it('rejects cross-host requests before downloading and archive checksum mismatches', async () => {
    await expect(
      stageUv('/tmp/uv', 'linux', 'x64', {
        hostPlatform: 'darwin',
        hostArch: 'arm64',
        download: unexpectedFetch,
      }),
    ).rejects.toThrow('requires a native build host')

    await expect(
      stageUv('/tmp/uv', 'darwin', 'arm64', {
        hostPlatform: 'darwin',
        hostArch: 'arm64',
        download: async () => Buffer.from('wrong archive'),
        cachedDownload: fetchCachedBytes,
      }),
    ).rejects.toThrow('archive checksum mismatch')
  })

  it('rejects a license whose downloaded bytes do not match the pinned digest', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'uv-stage-license-'))
    const executable = Buffer.alloc(16)
    executable.writeUInt32LE(0xfeedfacf, 0)
    executable.writeUInt32LE(0x0100000c, 4)
    const archive = tarArchive(
      tarEntry('uv-aarch64-apple-darwin/uv', executable),
    )
    const archiveDigest = createHash('sha256').update(archive).digest('hex')
    const pins = {
      ...UV_PINS,
      targets: {
        ...UV_PINS.targets,
        'darwin-arm64': {
          archive: 'uv-aarch64-apple-darwin.tar.gz',
          sha256: archiveDigest,
          executable: 'uv-aarch64-apple-darwin/uv',
        },
      },
    }
    try {
      await expect(
        stageUv(root, 'darwin', 'arm64', {
          pins,
          hostPlatform: 'darwin',
          hostArch: 'arm64',
          validateVersion: () => {},
          download: async url =>
            url.endsWith('uv-aarch64-apple-darwin.tar.gz')
              ? archive
              : Buffer.from('incorrect license bytes'),
          cachedDownload: fetchCachedBytes,
        }),
      ).rejects.toThrow('license checksum mismatch')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
