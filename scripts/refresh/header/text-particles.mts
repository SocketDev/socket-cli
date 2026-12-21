import { blockGeometry } from './block-artwork.mts'
import { density } from './design.mts'
import {
  blockTileBounds,
  blockTiles,
} from '../../../src/utils/terminal/header/block-grid.mts'
import {
  blockParticleInset,
  blockParticleReach,
  sampleTextParticle,
  sampleTextParticleCells,
} from '../../../src/utils/terminal/header/text-motion.mts'

import type { Design, Field } from './design.mts'
import type { sampleParticle } from './particles.mts'
import type { TextParticleTrack } from '../../../src/utils/terminal/header/text-motion.mts'

type Particle = Parameters<typeof sampleParticle>[0]
type TextDesign = Pick<Design, 'textShield' | 'blockFallback'>
type Part = 'shield' | 'word'

interface InkTile {
  cell: number
  x: number
  y: number
  halfWidth: number
  halfHeight: number
  bit: number
  clear: boolean
  line: number
}

interface Hit {
  cell: number
  phase: number
  coverage: number
}

interface Visit {
  light: number
  age: number
}

interface Candidate {
  track: TextParticleTrack
  score: number
}

const samples = 24
const cellWidth = 2
const cellHeight = 6

function particleInk(
  design: TextDesign,
  part: Part,
  scaleX: number,
  scaleY: number,
) {
  const artwork = blockGeometry(design)
  const tiles = blockTiles(artwork, cellWidth, cellHeight).filter(tile =>
    part === 'shield' ? tile.kind !== 'word' : tile.kind === 'word',
  )
  if (!tiles.length) {
    return undefined
  }
  // The shield's coordinate bounds include the bolt. Its tiles supply no ink.
  const { height, left, top, width } = blockTileBounds(tiles)
  const bolt = tiles.filter(tile => tile.kind === 'bolt')
  const ink = tiles
    .filter(tile => tile.kind === part)
    .map(tile => ({
      cell: tile.row * artwork.columns + tile.column,
      bit: tile.bit,
      line: tile.y / tile.height,
      clear:
        artwork.rows[tile.row]![tile.column]![0] === '█' &&
        !bolt.some(
          point =>
            Math.abs(point.x - tile.x) / tile.width +
              Math.abs(point.y - tile.y) / tile.height ===
            1,
        ),
      x: tile.driftX * scaleX,
      y: tile.driftY * scaleY,
      halfWidth: (tile.width * scaleX) / width,
      halfHeight: (tile.height * scaleY) / height,
    }))

  function crossing(track: TextParticleTrack, first: number, second: number) {
    const { columns } = artwork
    const fromColumn = first % columns
    const toColumn = second % columns
    const fromRow = Math.floor(first / columns)
    const toRow = Math.floor(second / columns)
    const dx = toColumn - fromColumn
    const dy = toRow - fromRow
    if (Math.abs(dx) + Math.abs(dy) !== 1) {
      return undefined
    }
    const axis = dx ? 'x' : 'y'
    const travel = track.to[axis] - track.from[axis]
    if (travel * (dx || dy) <= 0) {
      return undefined
    }
    const edge = dx
      ? (2 * (Math.max(fromColumn, toColumn) * cellWidth - left)) / width - 1
      : (2 * (Math.max(fromRow, toRow) * cellHeight - top)) / height - 1
    const age = (edge - track.from[axis]) / travel
    const distance = Math.hypot(
      (track.to.x - track.from.x) * scaleX,
      (track.to.y - track.from.y) * scaleY,
    )
    const alignment = (Math.abs(travel) * (dx ? scaleX : scaleY)) / distance
    return age > 0 && age < 1 ? { age, alignment } : undefined
  }

  // A solid cell can draw one dot in its second color. Keep only
  // neighboring diagonal pairs that leave a gap around the bolt.
  const diagonals = []
  if (part === 'shield') {
    const clear = ink.filter(tile => tile.clear)
    for (const start of clear) {
      for (const end of clear) {
        if (
          start.cell === end.cell &&
          start.x !== end.x &&
          Math.abs(start.line - end.line) === 1
        ) {
          diagonals.push({ start, end })
        }
      }
    }
  }
  return { tiles: ink, columns: artwork.columns, crossing, diagonals }
}

function nearestInk(x: number, y: number, radius: number, tiles: InkTile[]) {
  let cell = -1
  let coverage = 0
  for (const tile of tiles) {
    const dx = Math.max(0, Math.abs(x - tile.x) - tile.halfWidth)
    const dy = Math.max(0, Math.abs(y - tile.y) - tile.halfHeight)
    const reach = radius + Math.min(tile.halfWidth, tile.halfHeight)
    const weight = 1 - (dx * dx + dy * dy) / (reach * reach)
    if (weight > coverage) {
      coverage = weight
      cell = tile.cell
    }
  }
  return { cell, coverage }
}

function handoffCandidate(
  source: TextParticleTrack,
  visits: Map<number, Visit>,
  hits: Hit[],
  crossing: NonNullable<ReturnType<typeof particleInk>>['crossing'],
) {
  let best: Candidate | undefined
  for (const [first, from] of visits) {
    const start = from.age / from.light
    for (const [second, to] of visits) {
      const end = to.age / to.light
      if (end - start < 1 / samples) {
        continue
      }
      const boundary = crossing(source, first, second)
      if (!boundary) {
        continue
      }
      const { age, alignment } = boundary
      const span = (end - start) / 2
      const track = {
        ...source,
        cells: [first, second] as const,
        handoff: [Math.max(0, age - span), Math.min(1, age + span)] as const,
      }
      let leading = 0
      let trailing = 0
      for (const hit of hits) {
        const light = sampleTextParticleCells(track, hit.phase)
        if (hit.cell === first) {
          leading += hit.coverage * light.first
        } else if (hit.cell === second) {
          trailing += hit.coverage * light.second
        }
      }
      // Favor well lit ink on both sides of the handoff.
      const score =
        (leading + trailing + 2 * Math.min(leading, trailing)) * alignment
      if (!best || score > best.score) {
        best = { track, score }
      }
    }
  }
  return best
}

function mapParticles(
  field: Field,
  tracks: readonly Particle[],
  part: Part,
  design: TextDesign,
) {
  const unit = Math.min(field.width, field.height)
  const scaleX = field.width / unit
  const scaleY = field.height / unit
  const geometry = particleInk(design, part, scaleX, scaleY)
  const diagonal: Candidate[] = []
  const moving: Candidate[] = []
  const singleCell: Candidate[] = []
  if (!geometry?.tiles.length) {
    return []
  }
  const { crossing, tiles } = geometry
  const distance = (point: TextParticleTrack['from'], tile: InkTile) =>
    ((point.x * scaleX - tile.x) / (2 * tile.halfWidth)) ** 2 +
    ((point.y * scaleY - tile.y) / (2 * tile.halfHeight)) ** 2
  for (const { delay, dx, dy, fade, radius, x, y } of tracks) {
    if ((!dx && !dy) || radius <= 0 || fade <= 0) {
      continue
    }
    const from = {
      x: (2 * density * (x - field.x)) / field.width - 1,
      y: (2 * density * (y - field.y)) / field.height - 1,
    }
    const track: TextParticleTrack = {
      from,
      to: {
        x: from.x + (2 * density * dx) / field.width,
        y: from.y + (2 * density * dy) / field.height,
      },
      delay,
      fade,
      // Node versions can differ by a last bit in the source radius.
      // Keep the same subpixel precision in the designer and generated JSON.
      radius: Number(((2 * density * radius) / unit).toFixed(12)),
      cells: [-1, -1],
    }
    const hits: Hit[] = []
    const visits = new Map<number, Visit>()
    for (let i = 0; i < samples; i++) {
      const age = (i + 0.5) / samples
      const phase = delay + age
      const sample = sampleTextParticle(track, phase)
      const ink = nearestInk(
        sample.x * scaleX,
        sample.y * scaleY,
        sample.radius,
        tiles,
      )
      if (ink.coverage > 0) {
        hits.push({ ...ink, phase })
        const visit = visits.get(ink.cell) ?? {
          light: 0,
          age: 0,
        }
        const light = ink.coverage * sample.light
        visit.light += light
        visit.age += age * light
        visits.set(ink.cell, visit)
      }
    }
    const midX = (track.from.x + track.to.x) / 2
    const midY = (track.from.y + track.to.y) / 2
    const corner =
      part === 'shield' ? Math.min(Math.abs(midX), Math.abs(midY)) : 0
    const strength =
      Math.min(1, track.radius / 0.07) *
      (1 - Math.min(0.5, Math.max(0, corner - 0.55)))
    // Fit both axes together. Rounding them separately at draw time
    // turns even a slanted source ray into horizontal or vertical steps.
    for (const { end, start } of geometry.diagonals) {
      const visit = visits.get(start.cell)
      if (
        !visit ||
        dx * (end.x - start.x) <= 0 ||
        dy * (end.y - start.y) <= 0
      ) {
        continue
      }
      const error = distance(track.from, start) + distance(track.to, end)
      diagonal.push({
        track: {
          ...track,
          cells: [start.cell, end.cell],
          steps: [start.bit, end.bit],
        },
        score: (visit.light * strength) / (1 + error),
      })
    }
    // Sparse custom shields can only pulse in place. Reserve straight
    // cell-to-cell fades for the lettering.
    const handoff =
      part === 'word' && handoffCandidate(track, visits, hits, crossing)
    if (handoff) {
      moving.push({ track: handoff.track, score: handoff.score * strength })
    } else {
      for (const [cell, { light }] of visits) {
        singleCell.push({
          track: { ...track, cells: [cell, cell] },
          score: light * strength,
        })
      }
    }
  }
  if (part === 'shield') {
    return selectShieldPaths(
      diagonal.length ? diagonal : singleCell,
      geometry.columns,
    )
  }
  return selectWordPaths(moving.length ? moving : singleCell)
}

function selectShieldPaths(candidates: Candidate[], columns: number) {
  const selected: TextParticleTrack[] = []
  // Favor different launch times, so the whole shield never pulses at once.
  while (selected.length < 4) {
    let best: TextParticleTrack | undefined
    let bestScore = 0
    for (const { score, track } of candidates) {
      let spacing = 0.5
      for (const other of selected) {
        if (pathsOverlap(track, other, columns)) {
          spacing = 0
          break
        }
        const delta = Math.abs(track.delay - other.delay)
        spacing = Math.min(spacing, delta, 1 - delta)
      }
      if (score * spacing > bestScore) {
        best = track
        bestScore = score * spacing
      }
    }
    if (!best) {
      break
    }
    selected.push(best)
  }
  return selected
}

// Each step owns a row for part of the loop. Check the full time
// interval, including the diagonal overlap and wrap back to zero.
function pathsOverlap(
  a: TextParticleTrack,
  b: TextParticleTrack,
  columns: number,
) {
  if (a.cells[0] % columns === b.cells[0] % columns) {
    return true
  }
  if (Math.floor(a.cells[0] / columns) !== Math.floor(b.cells[0] / columns)) {
    return false
  }
  if (!a.steps || !b.steps) {
    return true
  }
  const intervals = (track: TextParticleTrack) => {
    const reach = blockParticleReach(track.radius)
    return [
      [blockParticleInset, 0.5 + reach],
      [0.5 - reach, 1 - blockParticleInset],
    ] as const
  }
  for (const i of [0, 1] as const) {
    for (const j of [0, 1] as const) {
      if (
        Math.floor(Math.log2(a.steps[i]) / 2) !==
        Math.floor(Math.log2(b.steps[j]) / 2)
      ) {
        continue
      }
      const [start, end] = intervals(a)[i]
      const [otherStart, otherEnd] = intervals(b)[j]
      const delta = b.delay + otherStart - a.delay - start
      const gap = delta - Math.floor(delta)
      if (gap < end - start || 1 - gap < otherEnd - otherStart) {
        return true
      }
    }
  }
  return false
}

function selectWordPaths(candidates: Candidate[]) {
  let first: Candidate | undefined
  for (const candidate of candidates) {
    if (!first || candidate.score > first.score) {
      first = candidate
    }
  }
  if (!first) {
    return []
  }

  const { track } = first
  let second: Candidate | undefined
  let bestScore = 0
  for (const candidate of candidates) {
    const other = candidate.track
    const shared = other.cells.filter(cell => track.cells.includes(cell))
    if (shared.length === other.cells.length || other.delay === track.delay) {
      continue
    }
    const delta = Math.abs(other.delay - track.delay)
    const phaseGap = Math.min(delta, 1 - delta)
    const distance = Math.hypot(
      (other.from.x + other.to.x - track.from.x - track.to.x) / 2,
      (other.from.y + other.to.y - track.from.y - track.to.y) / 2,
    )
    const opposite = other.from.x * track.from.x < 0
    const score =
      (candidate.score *
        (1 + 3 * phaseGap + Math.min(1, distance) + Number(opposite))) /
      (1 + shared.length)
    if (score > bestScore) {
      second = candidate
      bestScore = score
    }
  }
  return second ? [track, second.track] : [track]
}

export function mapShieldParticles(
  field: Field,
  tracks: readonly Particle[],
  design: TextDesign,
) {
  return tracks.length ? mapParticles(field, tracks, 'shield', design) : []
}

export function mapWordParticles(
  field: Field,
  tracks: readonly Particle[],
  design: TextDesign,
) {
  return tracks.length ? mapParticles(field, tracks, 'word', design) : []
}
