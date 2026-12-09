import { optimize, querySelectorAll } from 'svgo'

import { assertSameSvgPixels } from '../../../scripts/assets/pixels.mts'
import { minifySvg } from '../../../scripts/assets/svg.mts'

import type { CustomPlugin } from 'svgo'

const svgDataPrefix = 'data:image/svg+xml;base64,'

// Draw Termless emoji directly so standalone SVG viewers can block image loads.
const inlineTerminalEmoji: CustomPlugin = {
  name: 'inlineTerminalEmoji',
  fn(root) {
    for (const image of querySelectorAll(root, 'image')) {
      if (image.type !== 'element') {
        continue
      }
      const { href, ...placement } = image.attributes
      if (!href?.startsWith(svgDataPrefix)) {
        continue
      }

      const svg = Buffer.from(href.slice(svgDataPrefix.length), 'base64')
      optimize(svg.toString('utf8'), {
        plugins: [
          {
            name: 'copyEmojiArtwork',
            fn(artwork) {
              const icon = artwork.children.find(
                node => node.type === 'element',
              )
              if (icon?.name !== 'svg') {
                return
              }
              image.name = 'svg'
              image.attributes = { ...icon.attributes, ...placement }
              image.children = icon.children
            },
          },
        ],
      })
    }
  },
}

/** Compare minification against the artwork the terminal snapshot should show. */
export async function optimizeSvg(
  svg: string,
  plugins: CustomPlugin[] = [],
): Promise<string> {
  const artwork =
    plugins.length || svg.includes(svgDataPrefix)
      ? optimize(svg, { plugins: [...plugins, inlineTerminalEmoji] }).data
      : svg
  const optimized = minifySvg(artwork, [
    'removeDoctype',
    'removeXMLProcInst',
    'removeComments',
    'removeMetadata',
  ])
  await assertSameSvgPixels(artwork, optimized)
  return optimized
}
