// A rejected candidate can be discarded while another encoder still succeeds.
export class PngQualityError extends Error {}

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const displayChunks = new Set(['sRGB', 'pHYs', 'bKGD'])
const structuralChunks = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'])

function* chunks(png: Buffer) {
  if (!png.subarray(0, 8).equals(signature)) {
    throw new PngQualityError('Invalid PNG signature.')
  }
  for (let offset = 8; offset + 12 <= png.length; ) {
    const length = png.readUInt32BE(offset)
    const start = offset + 8
    const end = start + length
    if (end + 4 > png.length) {
      break
    }
    const type = png.toString('ascii', start - 4, start)
    yield { type, data: png.subarray(start, end) }
    offset = end + 4
    if (type === 'IEND' && offset === png.length) {
      return
    }
  }
  throw new PngQualityError('Incomplete PNG chunk stream.')
}

// Slimdeer records the unmarked file length so repeat checks do not recompress its output.
export function isSlimdeerPng(png: Buffer): boolean {
  for (const { data, type } of chunks(png)) {
    if (type === 'IDAT') {
      break
    }
    if (type === 'tEXt') {
      const length = png.length - data.length - 12
      if (
        data.equals(Buffer.from(`Software\0pngdeer ${length}`)) ||
        data.equals(Buffer.from(`Software\0slimdeer ${length}`))
      ) {
        return true
      }
    }
  }
  return false
}

export function isStaticPng(png: Buffer) {
  for (const { type } of chunks(png)) {
    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') {
      return false
    }
  }
  return true
}

// A single RGBA8 frame cannot verify animation, color profiles, or custom metadata.
export function isSimplePng(
  png: Buffer,
  { keepBackground = false } = {},
): boolean {
  return !pngSkipReason(png, keepBackground)
}

export function pngSkipReason(
  png: Buffer,
  keepBackground: boolean,
): string | undefined {
  for (const { data, type } of chunks(png)) {
    // An indexed background depends on the original palette order.
    if (type === 'bKGD' && (!keepBackground || png[25] === 3)) {
      return 'Socket can’t check this PNG background.'
    }
    if (type === 'IHDR' && data[8]! > 8) {
      return 'Socket can’t check 16-bit PNGs.'
    }
    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') {
      return 'Socket can’t check animated PNGs.'
    }
    if (!structuralChunks.has(type) && !displayChunks.has(type)) {
      return 'Socket can’t check this PNG metadata.'
    }
  }
  return undefined
}

// Color intent and physical pixel size affect display even when decoded pixels match.
export function samePngDisplayMetadata(
  original: Buffer,
  candidate: Buffer,
): boolean {
  const display = (png: Buffer) =>
    Array.from(chunks(png))
      .filter(({ type }) => displayChunks.has(type))
      .map(({ data, type }) => type + data.toString('hex'))
      .sort()
  const before = display(original)
  const after = display(candidate)
  return (
    before.length === after.length &&
    before.every((value, i) => value === after[i])
  )
}

// Keep the original color type when a background is present.
export function hasPngBackground(png: Buffer) {
  for (const { type } of chunks(png)) {
    if (type === 'bKGD') {
      return true
    }
    if (type === 'IDAT') {
      break
    }
  }
  return false
}
