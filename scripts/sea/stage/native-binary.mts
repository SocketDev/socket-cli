export function validateNativeBinary(
  bytes: Buffer,
  platform: string,
  arch: string,
  name: string,
): void {
  let valid = false
  if (platform === 'darwin' && bytes.length >= 8) {
    const magic = bytes.readUInt32LE(0)
    const cpu = bytes.readUInt32LE(4)
    valid =
      (magic === 0xfeedfacf || magic === 0xcffaedfe) &&
      ((arch === 'arm64' && (cpu === 0x0100000c || cpu === 0x0c000001)) ||
        (arch === 'x64' && (cpu === 0x01000007 || cpu === 0x07000001)))
  } else if (platform === 'linux' && bytes.length >= 20) {
    const machine =
      bytes[5] === 2 ? bytes.readUInt16BE(18) : bytes.readUInt16LE(18)
    valid =
      bytes.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) &&
      ((arch === 'arm64' && machine === 183) ||
        (arch === 'x64' && machine === 62))
  } else if (
    platform === 'win32' &&
    bytes.length >= 64 &&
    bytes.toString('ascii', 0, 2) === 'MZ'
  ) {
    const peOffset = bytes.readUInt32LE(0x3c)
    valid =
      peOffset + 6 <= bytes.length &&
      bytes.toString('ascii', peOffset, peOffset + 4) === 'PE\0\0' &&
      ((arch === 'arm64' && bytes.readUInt16LE(peOffset + 4) === 0xaa64) ||
        (arch === 'x64' && bytes.readUInt16LE(peOffset + 4) === 0x8664))
  }
  if (!valid) {
    throw new Error(`${name} binary does not match target ${platform}-${arch}`)
  }
}
