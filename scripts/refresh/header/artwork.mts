import { readFile } from 'node:fs/promises'

import sharp from 'sharp'
import { optimize } from 'svgo'

import { projectBoltLight, renderBoltLightDefinitions } from './bolt-light.mts'
import {
  density,
  dotRadius,
  dotSvg,
  fitDots,
  layoutTransforms,
  layouts,
  outlineParts,
  particleSpeedRange,
  parts,
  renderDots,
  renderLogoOutline,
  renderLogoOutlineMask,
  renderPlacedDots,
  renderShieldGradient,
  renderSolidLetters,
  renderVectorShield,
  renderWordOutlineGradient,
  renderWordRim,
  wordRimCoreStroke,
  wordRimParticleColor,
} from './design.mts'
import {
  fitRestingParticle,
  fitWordRimParticles,
  prepareDottedWordParticleTracks,
  prepareShieldParticleTracks,
  prepareWordRimParticleTracks,
  sampleParticle,
} from './particles.mts'
import {
  gleamInterval,
  gleamPosition,
  headerColumns,
  headerImageColumns,
} from '../../../src/utils/terminal/header/art.mts'

import type { Design, Field, Part } from './design.mts'

// Supersample the vector art before resizing to 10 pixels per terminal column.
const imageWidth = headerImageColumns * 10
const imageHeight = Math.round((imageWidth * 58) / 288)

export const logoSource = 'scripts/refresh/header/logo-text.caa966f0.svg'
export const designPath = new URL('design.json', import.meta.url)
export const readLogo = () =>
  readFile(new URL('../../../' + logoSource, import.meta.url), 'utf8')

export function frameViewBox(layout: Design['layout']) {
  // Give the taller shield headroom on the same 288 × 58 terminal canvas.
  return layout === 'larger'
    ? '-1 3.7 147 29.604166667'
    : '-1 5 132 26.583333333'
}

export function vectorLogo(
  source: string,
  layout: Design['layout'],
  mask?: Part,
) {
  const transforms = layoutTransforms(layout)
  return optimize(source, {
    plugins: [
      {
        name: 'header-layers',
        fn: () => ({
          element: {
            enter(node) {
              if (node.name === 'svg') {
                Object.assign(
                  node.attributes,
                  mask
                    ? {
                        viewBox: '0 0 95 36',
                        width: String(95 * density),
                        height: String(36 * density),
                      }
                    : {
                        viewBox: frameViewBox(layout),
                        width: '288',
                        height: '58',
                      },
                )
              }
              if (node.name !== 'path') {
                return
              }
              const fill = node.attributes['fill']
              const part =
                fill === '#f7f3ef'
                  ? 'word'
                  : fill === '#fff'
                    ? 'bolt'
                    : 'shield'
              node.attributes['data-part'] = part
              node.attributes['transform'] =
                transforms[part === 'word' ? 'word' : 'shield']
              if (mask) {
                if (mask === part) {
                  node.attributes['fill'] = '#fff'
                } else {
                  node.attributes['display'] = 'none'
                }
              }
            },
          },
        }),
      },
    ],
  }).data
}

export function logoOutlines(source: string) {
  const outlines: Record<Part, string[]> = { word: [], bolt: [], shield: [] }
  optimize(vectorLogo(source, 'official'), {
    plugins: [
      {
        name: 'trace',
        fn: () => ({
          element: {
            enter({ attributes, name }) {
              if (name === 'path' && attributes['fill'] !== '#f9f9f9') {
                outlines[attributes['data-part'] as Part].push(
                  `<path d="${attributes['d']}"/>`,
                )
              }
            },
          },
        }),
      },
    ],
  })
  return outlines
}

// Keep the original gradient, underlay, and white bolt as SVG paths.
export function shieldDefinition(source: string) {
  return optimize(source, {
    plugins: [
      {
        name: 'shield-symbol',
        fn: () => ({
          element: {
            enter(node) {
              if (node.name !== 'svg') {
                return
              }
              node.name = 'g'
              node.attributes = { id: 'vector-shield' }
              node.children = node.children.filter(
                child =>
                  child.type !== 'element' ||
                  child.attributes['fill'] !== '#f7f3ef',
              )
              const underlay = node.children.find(
                child =>
                  child.type === 'element' &&
                  child.attributes['fill'] === '#f9f9f9',
              )
              if (underlay?.type !== 'element' || !underlay.attributes['d']) {
                throw new Error('Missing shield contour')
              }
              node.children.push({
                type: 'element',
                name: 'defs',
                attributes: {},
                children: [
                  {
                    type: 'element',
                    name: 'path',
                    attributes: {
                      id: 'shield-contour',
                      d: underlay.attributes['d'],
                    },
                    children: [],
                  },
                ],
              })
              const bolt = node.children.find(
                child =>
                  child.type === 'element' &&
                  child.attributes['fill'] === '#fff',
              )
              if (bolt?.type !== 'element') {
                throw new Error('Missing shield bolt')
              }
              bolt.attributes['id'] = 'vector-bolt'
            },
          },
        }),
      },
    ],
  }).data
}

// Approximate the distance to the contour with two passes over an antialiased mask.
// Store eighths of a mask pixel. This is more precision than the final header displays.
export async function makeField(source: string, part: Part): Promise<Field> {
  const { data, info } = await sharp(
    Buffer.from(vectorLogo(source, 'official', part)),
  )
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  let left = info.width,
    top = info.height,
    right = -1,
    bottom = -1
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const i = (y * info.width + x) * 4
      if (data[i]! * data[i + 3]! < 128 * 255) {
        continue
      }
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  }
  if (right < left) {
    throw new Error(`Official logo is missing its ${part} layer`)
  }
  const width = right - left + 3,
    height = bottom - top + 3
  // Shield rim insets can exceed the range of an 8-bit distance field.
  const distances = new Uint16Array(width * height)
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = ((top + y - 1) * info.width + left + x - 1) * 4
      if (data[i]! * data[i + 3]! >= 128 * 255) {
        distances[y * width + x] = 0xffff
      }
    }
  }
  for (const step of [1, -1]) {
    for (let row = 1; row < height - 1; row++) {
      for (let col = 1; col < width - 1; col++) {
        const y = step === 1 ? row : height - 1 - row,
          x = step === 1 ? col : width - 1 - col
        const i = y * width + x,
          prev = i - step * width
        distances[i] = Math.min(
          distances[i]!,
          distances[i - step]! + 8,
          distances[prev]! + 8,
          distances[prev - 1]! + 11,
          distances[prev + 1]! + 11,
        )
      }
    }
  }
  return {
    x: (left - 1) / density,
    y: (top - 1) / density,
    width,
    height,
    data: distances,
  }
}

export async function logoFields(source: string) {
  const [word, bolt, shield] = await Promise.all(
    parts.map(part => makeField(source, part)),
  )
  return { word: word!, bolt: bolt!, shield: shield! }
}

export async function prepareHeaderArtwork(source: string, design: Design) {
  const fields = await logoFields(source)
  const transforms = layoutTransforms(design.layout)
  const occupied: Array<{ x: number; y: number; radius: number }> = []
  const style = design.shieldStyle ?? 'dotted'
  const partsInOrder: Part[] = style === 'dotted' ? ['shield', 'bolt'] : []
  const wordStyle = design.wordStyle ?? 'dotted'
  if (wordStyle === 'dotted') {
    partsInOrder.push('word')
  }
  const includeBoltLight = Boolean(design.gleam?.shield)
  const shieldDefs =
    style === 'dotted' && !includeBoltLight
      ? ''
      : `<defs>${shieldDefinition(source)}</defs>`
  let shield =
    style === 'dotted'
      ? ''
      : `<g transform="${transforms.shield}">${renderVectorShield(style, fields.shield, dotRadius('shield', design.shield.size, design.layout), 'rim-mask', design.shield.edgeTaper)}</g>`
  if (
    style === 'rim' &&
    (design.shield.brush || design.shield.placed?.length)
  ) {
    const settings = design.shield
    const grid = fitDots(
      fields.shield,
      'shield',
      settings.size,
      design.layout,
      fields.bolt,
    )
    const ink: typeof occupied = []
    renderDots(
      'shield',
      grid,
      settings.taper,
      settings.gapFill,
      settings.brush,
      ink,
      settings.edgeTaper,
    )
    const gaps = ink
      .slice(grid.dots.length)
      .map(dot => fitRestingParticle(fields.shield, dot))
      .map(({ radius, x, y }) => dotSvg('shield', x, y, radius, '#b475f0'))
      .join('')
    const manual = renderPlacedDots(
      'shield',
      settings.placed ?? [],
      fields.shield,
      ink,
    )
    shield += `<g transform="${transforms.shield}">${gaps}${manual}</g>`
  }

  const refs = logoOutlines(source)
  const wordDefs =
    wordStyle !== 'dotted' || design.wordOutline
      ? `<g id="ref-word">${refs.word.join('')}</g>`
      : ''
  const boltDefs = includeBoltLight
    ? `<g id="ref-bolt">${refs.bolt.join('')}</g>`
    : ''
  const aperture = {
    x: fields.bolt.x,
    y: fields.bolt.y,
    width: fields.bolt.width / density,
    height: fields.bolt.height / density,
  }
  const span = fields.word.x + fields.word.width / density - fields.shield.x
  const shieldScale = layouts[design.layout].scale
  let word = ''
  if (wordStyle !== 'dotted') {
    let art = renderSolidLetters()
    if (wordStyle === 'rim') {
      const settings = design.word
      const base = fitWordRimParticles(
        fields.word,
        settings.size,
        settings.taper,
      )
      const grid = fitDots(fields.word, 'word', settings.size, design.layout)
      const ink: typeof occupied = []
      renderDots(
        'word',
        grid,
        settings.taper,
        settings.gapFill,
        settings.brush,
        ink,
      )
      const rim: typeof occupied = [...base, ...ink.slice(grid.dots.length)]
      const marks = settings.placed ?? []
      renderPlacedDots('word', marks, fields.word, rim)
      art = renderWordRim(fields.word, settings.size, [
        ...base,
        ...rim
          .slice(base.length)
          .map(dot => fitRestingParticle(fields.word, dot)),
      ])
    }
    word += `<g transform="${transforms.word}">${art}</g>`
  }
  const inks: Record<Part, typeof occupied> = { shield: [], bolt: [], word: [] }
  const circleLayers = partsInOrder.map(part => {
    const settings = design[part]
    const start = occupied.length
    const dots = renderDots(
      part,
      fitDots(fields[part], part, settings.size, design.layout, fields.bolt),
      settings.taper,
      settings.gapFill,
      settings.brush,
      occupied,
      settings.edgeTaper,
    )
    inks[part].push(...occupied.slice(start))
    return { part, dots }
  })
  const manualLayers = partsInOrder.map(part => {
    const layer = part === 'word' ? 'word' : 'shield'
    const start = occupied.length
    const dots = renderPlacedDots(
      part,
      design[part].placed ?? [],
      fields[layer],
      occupied,
    )
    inks[part].push(...occupied.slice(start))
    return { part, dots }
  })
  function wrapArt(part: Part, dots: string) {
    return `<g transform="${transforms[part === 'word' ? 'word' : 'shield']}">${dots}</g>`
  }
  const animatedShield =
    design.particles.shield.animate && style !== 'solid'
      ? prepareShieldParticleTracks(
          fields,
          design,
          style === 'dotted',
          inks.shield,
        )(design.particles.shield)
      : undefined
  const animatedWord =
    design.particles.word.animate && wordStyle !== 'solid'
      ? wordStyle === 'dotted'
        ? prepareDottedWordParticleTracks(
            fields.word,
            design.word,
            inks.word,
          )(design.particles.word)
        : prepareWordRimParticleTracks(
            fields.word,
            fitWordRimParticles(
              fields.word,
              design.word.size,
              design.word.taper,
            ),
            design.word.size,
          )(design.particles.word)
      : undefined
  const shieldTracks = animatedShield && [
    ...animatedShield.tracks,
    ...animatedShield.core,
  ]
  const wordTracks = Array.isArray(animatedWord)
    ? animatedWord
    : animatedWord && [...animatedWord.tracks, ...animatedWord.core]
  const sample = { x: 0, y: 0, radius: 0, opacity: 0 }
  function motionDots(
    part: 'shield' | 'word',
    tracks: Array<Parameters<typeof sampleParticle>[0]>,
    elapsed: number,
    color?: string,
    boundary?: Field,
  ) {
    const speed = design.particles[part].speed ?? particleSpeedRange.default
    const phase = (elapsed * speed) / gleamInterval
    return tracks
      .map(track => {
        const { opacity, radius, x, y } = sampleParticle(
          track,
          phase,
          sample,
          boundary,
        )
        if (opacity < 0.005 || radius === 0) {
          return ''
        }
        return `<g opacity="${opacity.toFixed(2)}">${dotSvg(part, x, y, radius, color)}</g>`
      })
      .join('')
  }
  const outlineDefs =
    design.shieldOutline || design.wordOutline
      ? `<defs>${design.shieldOutline && !shieldDefs ? shieldDefinition(source) : ''}${renderShieldGradient()}${design.wordOutline ? renderWordOutlineGradient(fields.word) : ''}</defs>`
      : ''
  const outlines = outlineParts
    .filter(part => design[`${part}Outline`])
    .map(part => {
      const alignment = design[`${part}OutlineAlignment`]
      const mask =
        alignment && alignment !== 'center'
          ? renderLogoOutlineMask(part, alignment)
          : ''
      const outline = renderLogoOutline(
        part,
        design[`${part}OutlineWidth`],
        design[`${part}OutlineColor`],
        alignment,
      )
      return `${mask}<g transform="${transforms[part]}">${outline}</g>`
    })
    .join('')
  const rasterize = (input: string) =>
    sharp(Buffer.from(input), { density: 288 })
      .resize(imageWidth, imageHeight)
      .png()
      .toBuffer()
  function artwork(elapsed?: number) {
    const animateShield = elapsed !== undefined && shieldTracks !== undefined
    const animateWord = elapsed !== undefined && wordTracks !== undefined
    const dots = [...circleLayers, ...manualLayers]
      .filter(
        ({ part }) =>
          (part !== 'shield' || !animateShield) &&
          (part !== 'word' || !animateWord),
      )
      .map(({ dots, part }) => wrapArt(part, dots))
      .join('')
    let shieldArt = shield
    if (animateShield) {
      const particles = motionDots(
        'shield',
        shieldTracks,
        elapsed,
        style === 'rim' ? 'white' : undefined,
      )
      if (style === 'rim' && animatedShield) {
        const radius = dotRadius('shield', design.shield.size, design.layout)
        const mask = `<mask id="animated-shield" maskUnits="userSpaceOnUse" x="-3" y="0" width="27" height="36" fill="white"><use href="#shield-contour" stroke="black" stroke-width="${2 * animatedShield.coreInset}" stroke-linejoin="round"/><use href="#vector-bolt" stroke="white" stroke-width="${2 * radius}"/>${particles}</mask>`
        shieldArt = wrapArt(
          'shield',
          `${mask}<use href="#vector-shield" mask="url(#animated-shield)"/>`,
        )
      } else {
        shieldArt = wrapArt('shield', particles)
      }
    }
    let wordArt = word
    if (animateWord) {
      const core =
        wordStyle === 'rim'
          ? renderWordRim(
              fields.word,
              design.word.size,
              [],
              false,
              wordRimCoreStroke +
                1.25 * dotRadius('word', design.word.size, 'official'),
            )
          : ''
      const boundary = wordStyle === 'dotted' ? fields.word : undefined
      wordArt = wrapArt(
        'word',
        core +
          motionDots(
            'word',
            wordTracks,
            elapsed,
            wordRimParticleColor,
            boundary,
          ),
      )
    }
    return rasterize(
      `<svg xmlns="http://www.w3.org/2000/svg" width="288" height="58" viewBox="${frameViewBox(design.layout)}"><defs>${wordDefs}${boltDefs}</defs>${shieldDefs}${shieldArt}${wordArt}${dots}${outlineDefs}${outlines}</svg>`,
    )
  }
  function lightFrame(gleamTime: number) {
    const boltX =
      (fields.shield.x +
        (gleamPosition(gleamTime) * span) / (headerColumns - 1)) /
      shieldScale
    const light = includeBoltLight
      ? projectBoltLight(aperture, boltX)
      : undefined
    if (!light) {
      return undefined
    }
    return rasterize(
      `<svg xmlns="http://www.w3.org/2000/svg" width="288" height="58" viewBox="${frameViewBox(design.layout)}"><defs>${boltDefs}${renderBoltLightDefinitions(light)}</defs>${shieldDefs}${wrapArt('shield', '<use href="#bolt-light"/>')}</svg>`,
    )
  }
  const [full, dotted] = await Promise.all([
    rasterize(vectorLogo(source, design.layout)),
    artwork(),
  ])
  const blocks = await sharp(full)
    .resize(96, 20, { fit: 'fill' })
    .png()
    .toBuffer()
  const pixelated = await sharp(blocks)
    .resize(imageWidth, imageHeight, { fit: 'fill', kernel: 'nearest' })
    .png()
    .toBuffer()
  return {
    fields,
    particles: { shield: shieldTracks ?? [], word: wordTracks ?? [] },
    images: [full, pixelated, dotted] as const,
    frame: artwork,
    lightFrame,
    animated: Boolean(shieldTracks || wordTracks),
  }
}

export async function renderHeaderImages(source: string, design: Design) {
  return (await prepareHeaderArtwork(source, design)).images
}
