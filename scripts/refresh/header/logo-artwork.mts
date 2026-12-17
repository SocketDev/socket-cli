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
  renderDots,
  renderLogoOutline,
  renderLogoOutlineMask,
  renderPlacedDots,
  renderShieldGradient,
  renderSolidLetters,
  renderVectorShield,
  renderWordOutlineGradient,
  renderWordRim,
  wordOffset,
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

export const vectorSize = { width: 288, height: 58 }
export const imageWidth = headerImageColumns * 10
export const imageHeight = Math.round(
  (imageWidth * vectorSize.height) / vectorSize.width,
)

export function frameViewBox(layout: Design['layout']) {
  // Give the taller shield headroom on the same 288 × 58 terminal canvas.
  return layout === 'larger'
    ? '-1 3.7 147 29.604166667'
    : '-1 5 132 26.583333333'
}

export function buildHeaderArtwork(
  fields: Record<Part, Field>,
  design: Design,
  refs: Record<Part, string[]>,
  shieldMarkup: string,
  includeMotion = true,
) {
  const transforms = layoutTransforms(design.layout)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${vectorSize.width}" height="${vectorSize.height}" viewBox="${frameViewBox(design.layout)}">`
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
      : `<defs>${shieldMarkup}</defs>`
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
    includeMotion && design.particles.shield.animate && style !== 'solid'
      ? prepareShieldParticleTracks(
          fields,
          design,
          style === 'dotted',
          inks.shield,
        )(design.particles.shield)
      : undefined
  const animatedWord =
    includeMotion && design.particles.word.animate && wordStyle !== 'solid'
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
      ? `<defs>${design.shieldOutline && !shieldDefs ? shieldMarkup : ''}${renderShieldGradient()}${design.wordOutline ? renderWordOutlineGradient(fields.word) : ''}</defs>`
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
    return `${svg}<defs>${wordDefs}${boltDefs}</defs>${shieldDefs}${shieldArt}${wordArt}${dots}${outlineDefs}${outlines}</svg>`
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
    return `${svg}<defs>${boltDefs}${renderBoltLightDefinitions(light)}</defs>${shieldDefs}${wrapArt('shield', '<use href="#bolt-light"/>')}</svg>`
  }
  const boltMask = `${svg}<g fill="white" transform="${transforms.shield}">${refs.bolt.join('')}</g></svg>`
  const frame = frameViewBox(design.layout).split(' ').map(Number)
  // Split in the gap. Antialiasing and outlines can extend past the S.
  const shieldEnd =
    (fields.shield.x + fields.shield.width / density) * shieldScale
  const inkSplit = (shieldEnd + fields.word.x + wordOffset(design.layout)) / 2
  return {
    artwork,
    lightFrame,
    boltMask,
    inkSplit: (inkSplit - frame[0]!) / frame[2]!,
    particles: { shield: shieldTracks ?? [], word: wordTracks ?? [] },
    animated: Boolean(shieldTracks || wordTracks),
  }
}
