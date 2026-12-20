import { createHash } from 'node:crypto'

import { optimize } from 'svgo'

import { renderBoltLightDefinitions } from './bolt-light.mts'
import { renderShieldGradient } from './design.mts'
import { motionLightStop, motionLighting } from './motion-lights.mts'
import { textMotionData } from './text-motion.mts'

import type { prepareHeaderArtwork } from './artwork.mts'
import type { Design } from './design.mts'
import type { TextLightStop } from '../../../src/utils/terminal/header/text-motion.mts'

function svgMotionProfile(template: string) {
  const gradients = new Map<
    string,
    { stops: TextLightStop[]; href: string | undefined }
  >()
  const definitions = [
    template,
    renderBoltLightDefinitions(),
    renderShieldGradient(),
  ]
    .flatMap(
      markup =>
        markup.match(
          /<(?:linear|radial)Gradient\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:linear|radial)Gradient>)/gu,
        ) ?? [],
    )
    .join('')
  const styles =
    /<style id="logo-motion-style">([\s\S]*?)<\/style>/u.exec(template)?.[1] ??
    ''
  optimize(
    `<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[${styles}]]></style><defs>${definitions}</defs></svg>`,
    {
      plugins: [
        { name: 'inlineStyles', params: { onlyMatchedOnce: false } },
        'convertStyleToAttrs',
        { name: 'convertColors', params: { shortname: false } },
        {
          name: 'read-motion-lights',
          fn: () => ({
            element: {
              enter(node) {
                if (
                  node.name !== 'linearGradient' &&
                  node.name !== 'radialGradient'
                ) {
                  return
                }
                const { href, id } = node.attributes
                if (!id) {
                  return
                }
                const stops = node.children.flatMap(child => {
                  if (child.type !== 'element' || child.name !== 'stop') {
                    return []
                  }
                  const raw = child.attributes['offset'] ?? '0'
                  return [
                    motionLightStop(
                      raw.endsWith('%')
                        ? Number.parseFloat(raw) / 100
                        : Number(raw),
                      child.attributes['stop-color'] ?? 'black',
                      Number(child.attributes['stop-opacity'] ?? 1),
                    ),
                  ]
                })
                gradients.set(id, { href: href?.slice(1), stops })
              },
            },
          }),
        },
      ],
    },
  )
  function stopsFor(id: string): readonly TextLightStop[] {
    const gradient = gradients.get(id)
    if (gradient?.stops.length) {
      return gradient.stops
    }
    if (gradient?.href) {
      return stopsFor(gradient.href)
    }
    throw new Error(`Missing stops for SVG gradient ${id}`)
  }
  return motionLighting(stopsFor)
}

const channels = ({ b, g, r }: TextLightStop) => [r, g, b]

export function headerMotionProfile(template: string) {
  const angle =
    /<linearGradient id="word-gleam"[^>]*gradientTransform="skewX\((-?[\d.]+)\)"/u.exec(
      template,
    )?.[1]
  if (angle === undefined) {
    throw new Error('The SVG word gleam must specify a skewX angle.')
  }
  const wordAngleDegrees = Number(angle)
  const wordShear = -Math.tan((wordAngleDegrees * Math.PI) / 180)
  const lighting = svgMotionProfile(template)
  const peak = lighting.word.reduce((best, stop) =>
    Math.abs(stop.offset - 0.5) < Math.abs(best.offset - 0.5) ? stop : best,
  )
  const edge =
    lighting.word.find(stop => stop.opacity && stop.offset < peak.offset) ??
    peak
  const shield = lighting.shield.reduce((best, stop) =>
    stop.opacity > best.opacity ? stop : best,
  )
  return {
    lighting,
    wordAngleDegrees,
    wordShear,
    gleamColors: {
      peak: channels(peak),
      edge: channels(edge),
      shield: channels(shield),
    },
  }
}

export function headerMotionFingerprint({
  lighting,
  wordAngleDegrees,
}: ReturnType<typeof headerMotionProfile>) {
  return createHash('sha256')
    .update(JSON.stringify({ lighting, wordAngleDegrees }))
    .digest('hex')
}

export function unicodeBlockMotion(
  design: Design,
  artwork: Pick<
    Awaited<ReturnType<typeof prepareHeaderArtwork>>,
    'fields' | 'particles'
  >,
  template: string,
) {
  return {
    ...textMotionData(design, artwork.fields, artwork.particles),
    ...headerMotionProfile(template),
  }
}
