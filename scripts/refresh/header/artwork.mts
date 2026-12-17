import { readFile } from 'node:fs/promises'

import sharp from 'sharp'
import { optimize } from 'svgo'

import { density, layoutTransforms, parts } from './design.mts'
import {
  buildHeaderArtwork,
  frameViewBox,
  imageHeight,
  imageWidth,
  vectorSize,
} from './logo-artwork.mts'

import type { Design, Field, Part } from './design.mts'

export { frameViewBox }

export const logoSource = 'scripts/refresh/header/logo-text.caa966f0.svg'
export const designPath = new URL('design.json', import.meta.url)
export const readLogo = () =>
  readFile(new URL('../../../' + logoSource, import.meta.url), 'utf8')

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
                        width: String(vectorSize.width),
                        height: String(vectorSize.height),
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
  const logo = buildHeaderArtwork(
    fields,
    design,
    logoOutlines(source),
    shieldDefinition(source),
  )
  const rasterize = (input: string) =>
    sharp(Buffer.from(input), { density: 288 })
      .resize(imageWidth, imageHeight)
      .png()
      .toBuffer()
  const [full, dotted] = await Promise.all([
    rasterize(vectorLogo(source, design.layout)),
    rasterize(logo.artwork()),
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
    particles: logo.particles,
    images: [full, pixelated, dotted] as const,
    frame: (elapsed: number) => rasterize(logo.artwork(elapsed)),
    lightFrame: (elapsed: number) => {
      const light = logo.lightFrame(elapsed)
      return light ? rasterize(light) : undefined
    },
    animated: logo.animated,
    inkSplit: logo.inkSplit,
    boltMask: () => rasterize(logo.boltMask),
  }
}

export async function renderHeaderImages(source: string, design: Design) {
  return (await prepareHeaderArtwork(source, design)).images
}
