// Store brush marks in the source SVG's 95 × 36 viewBox. A quarter-unit cell
// is smaller than the smallest dot diameter and stays put across presets.
const scale = 4
const columns = 95 * scale
const rows = 36 * scale
const cells = columns * rows
// Untouched cells retain the saved design's automatic gap fill.
export const autoFill = 101

export function readBrush(encoded?: string) {
  const mask = new Uint8Array(cells)
  if (encoded === undefined) {
    return mask.fill(autoFill)
  }
  if (typeof encoded !== 'string') {
    throw new Error('Invalid gap brush mask')
  }
  const relative = encoded.startsWith('v2:')
  if (relative || encoded.startsWith('v3:')) {
    const runs = atob(encoded.slice(3))
    let offset = 0
    for (let i = 0; i < runs.length; i += 3) {
      const value = runs.charCodeAt(i)
      const count = runs.charCodeAt(i + 1) * 256 + runs.charCodeAt(i + 2)
      if (
        value > (relative ? autoFill : autoFill + 100) ||
        !count ||
        offset + count > cells
      ) {
        throw new Error('Invalid gap brush mask')
      }
      // Preserve old strokes that scaled each gap individually.
      const size =
        relative && value > 0 && value < autoFill ? autoFill + value : value
      mask.fill(size, offset, offset + count)
      offset += count
    }
    if (offset !== cells) {
      throw new Error('Invalid gap brush mask')
    }
    return mask
  }
  // Earlier files selected cells with a single bit and a shared fill setting.
  if (encoded.length !== 4 * Math.ceil(cells / 8 / 3)) {
    throw new Error('Invalid gap brush mask')
  }
  const raw = atob(encoded)
  if (raw.length !== cells / 8) {
    throw new Error('Invalid gap brush mask')
  }
  for (let i = 0; i < cells; i++) {
    if (raw.charCodeAt(i >> 3) & (1 << (i & 7))) {
      mask[i] = autoFill
    }
  }
  return mask
}

export function writeBrush(mask: Uint8Array) {
  // Long runs of untouched cells keep saved strokes compact.
  const runs = []
  for (let start = 0; start < mask.length; ) {
    const value = mask[start]!
    let end = start + 1
    while (end < mask.length && mask[end] === value) {
      end++
    }
    const length = end - start
    runs.push(String.fromCharCode(value, length >> 8, length & 255))
    start = end
  }
  return 'v3:' + btoa(runs.join(''))
}

export function brushCell(x: number, y: number) {
  return Math.floor(y * scale) * columns + Math.floor(x * scale)
}

export function fillAt(mask: Uint8Array, x: number, y: number) {
  return mask[brushCell(x, y)]!
}

interface Position {
  x: number
  y: number
}

// Sweep a disk along the whole segment, even if the pointer skips pixels.
export function brushSegment(
  mask: Uint8Array,
  from: Position,
  to: Position,
  radius: number,
  fill: number,
  blocked?: ReadonlySet<number>,
) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length = dx * dx + dy * dy
  let changed = false
  for (
    let row = Math.max(
      0,
      Math.floor((Math.min(from.y, to.y) - radius) * scale),
    );
    row < Math.min(rows, (Math.max(from.y, to.y) + radius) * scale);
    row++
  ) {
    for (
      let col = Math.max(
        0,
        Math.floor((Math.min(from.x, to.x) - radius) * scale),
      );
      col < Math.min(columns, (Math.max(from.x, to.x) + radius) * scale);
      col++
    ) {
      const x = (col + 0.5) / scale - from.x
      const y = (row + 0.5) / scale - from.y
      const t = length
        ? Math.max(0, Math.min(1, (x * dx + y * dy) / length))
        : 0
      if ((x - t * dx) ** 2 + (y - t * dy) ** 2 > radius ** 2) {
        continue
      }
      const i = row * columns + col
      if (!blocked?.has(i) && mask[i] !== fill) {
        mask[i] = fill
        changed = true
      }
    }
  }
  return changed
}
