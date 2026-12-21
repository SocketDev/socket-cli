import {
  type GleamColors,
  gleamChannel,
  gleamRadius,
  gleamWeight,
  headerColumns,
  headerImageColumns,
  shieldTileWidth,
} from './art.mts'

// One byte per pixel. The top bit chooses violet for pale ink or white for
// colored ink. The remaining bits encode how much light can land here.
export function inkMask(
  data: Uint8Array | Uint8ClampedArray,
  stride: number,
  left: number,
  width: number,
  height: number,
  mask = new Uint8Array(width * height),
) {
  for (let y = 0; y < height; y++) {
    let offset = (y * stride + left) * 4
    for (let i = y * width; i < (y + 1) * width; i++, offset += 4) {
      const alpha = data[offset + 3]!
      if (!alpha) {
        mask[i] = 0
        continue
      }
      const r = data[offset]!,
        g = data[offset + 1]!,
        b = data[offset + 2]!
      const peak = Math.max(r, g, b)
      const opacity = Math.round((alpha * Math.min(1, peak / 200) * 127) / 255)
      mask[i] = opacity | (peak - Math.min(r, g, b) < 60 ? 128 : 0)
    }
  }
  return mask
}

// Restore frame-major masks once per block. Byte assignment wraps the signed
// changes, including transitions between pale ink and transparent pixels.
export function decodeMaskBlock(
  deltas: Uint8Array,
  size: number,
  target: Uint8Array,
) {
  // Seed each frame with the first mask. Only moving pixels need updates.
  const first = deltas.subarray(0, size)
  for (let start = 0; start < target.length; start += size) {
    target.set(first, start)
  }
  let i = size + Math.ceil(size / 8)
  for (let pixel = 0; pixel < size; pixel++) {
    if (!(deltas[size + (pixel >> 3)]! & (1 << (pixel & 7)))) {
      continue
    }
    let value = first[pixel]!
    let step = 0
    // Undo the second difference before applying the brightness step.
    for (let offset = pixel + size; offset < target.length; offset += size) {
      step += deltas[i++]!
      value += step
      target[offset] = value
    }
  }
}

// Keep one block per part. A new block reuses the same pixels, so paint
// the returned view before asking for another frame.
export function createMaskReader(
  framesPerBlock: number,
  frameCount: number,
  read: (block: number, maxOutputLength: number) => Uint8Array,
) {
  let current = -1
  let pixels: Uint8Array
  return (frame: number, size: number) => {
    const block = Math.floor(frame / framesPerBlock)
    if (current !== block) {
      pixels ??= new Uint8Array(size * framesPerBlock)
      const deltas = read(block, pixels.length + Math.ceil(size / 8))
      // The last block may be short. Its length sets the delta run length.
      const remaining = frameCount - block * framesPerBlock
      decodeMaskBlock(deltas, size, pixels.subarray(0, remaining * size))
      current = block
    }
    const start = (frame % framesPerBlock) * size
    return pixels.subarray(start, start + size)
  }
}

export function lightBounds(part: 'shield' | 'word', width: number) {
  const split = shieldTileWidth(width)
  return part === 'shield'
    ? { left: 0, width: split }
    : { left: split, width: width - split }
}

export type GleamSkew = { centerY: number; shear: number }

export type GleamInk = { left: number; right: number; wordSkew?: GleamSkew }

export function gleamShift(y: number, skew?: GleamSkew) {
  return skew ? Math.round((y - skew.centerY) * skew.shear) : 0
}

export function lightStrip(
  position: number,
  part: 'shield' | 'word',
  width: number,
  height: number,
  ink: GleamInk,
) {
  if (!Number.isFinite(position) || ink.right <= ink.left) {
    return undefined
  }
  const bounds = lightBounds(part, width)
  const skew = part === 'word' ? ink.wordSkew : undefined
  const firstShift = gleamShift(0, skew)
  const lastShift = gleamShift(height - 1, skew)
  const minShift = Math.min(firstShift, lastShift)
  const maxShift = Math.max(firstShift, lastShift)
  const cell = width / headerImageColumns
  const scale = (ink.right - ink.left) / (headerColumns - 1)
  const left = Math.max(
    bounds.left,
    Math.floor(
      (ink.left + (position - gleamRadius) * scale - maxShift) / cell,
    ) * cell,
  )
  const end = Math.min(
    bounds.left + bounds.width,
    Math.ceil((ink.left + (position + gleamRadius) * scale - minShift) / cell) *
      cell,
  )
  if (end <= left) {
    return undefined
  }
  return {
    left,
    width: end - left,
    offset: left - bounds.left,
    stride: bounds.width,
    scale,
    origin: ink.left,
    position,
    skew,
    minShift,
    maxShift,
  }
}

export function paintStrip(
  mask: Uint8Array,
  strip: NonNullable<ReturnType<typeof lightStrip>>,
  height: number,
  gleamColors: GleamColors,
  pixels: Uint8Array | Uint8ClampedArray,
) {
  const {
    left,
    maxShift,
    minShift,
    offset,
    origin,
    position,
    scale,
    skew,
    stride,
    width,
  } = strip
  // Shift the row's lookup index, so both straight and slanted sweeps
  // compute the light profile once per column, outside the pixel loop.
  const profileWidth = width + maxShift - minShift
  const alphas = new Float64Array(profileWidth)
  const colors = new Uint8ClampedArray(profileWidth * 6)
  for (let x = 0; x < profileWidth; x++) {
    const weight = gleamWeight((left + x + minShift - origin) / scale, position)
    if (!weight) {
      continue
    }
    const alpha = weight + (1 - weight) * Math.max(0, (weight - 0.8) / 0.2)
    alphas[x] = alpha
    for (let c = 0; c < 6; c++) {
      colors[x * 6 + c] = Math.round(
        gleamChannel(0, c % 3, weight, c >= 3, gleamColors) / alpha,
      )
    }
  }
  // The caller may reuse storage. Clear transparent gaps from the previous frame.
  pixels.fill(0)
  let visible = 0
  for (let y = 0; y < height; y++) {
    const shift = gleamShift(y, skew) - minShift
    for (let x = 0; x < width; x++) {
      const alpha = alphas[x + shift]!
      const code = mask[y * stride + offset + x]!
      if (!alpha || !(code & 127)) {
        continue
      }
      const color = (x + shift) * 6 + (code >>> 7) * 3
      const i = (y * width + x) * 4
      pixels[i] = colors[color]!
      pixels[i + 1] = colors[color + 1]!
      pixels[i + 2] = colors[color + 2]!
      const opacity = Math.round(((code & 127) * alpha * 255) / 127)
      pixels[i + 3] = opacity
      visible |= opacity
    }
  }
  return visible !== 0
}
