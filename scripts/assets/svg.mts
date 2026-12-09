import { isUtf8 } from 'node:buffer'

import { optimize } from 'svgo'

import type { Config, XastNode } from 'svgo'

type SvgPlugins = NonNullable<Config['plugins']>

// Shorten equivalent color names and hex codes. Keep fractional RGB channels exact.
const colors = {
  name: 'convertColors',
  params: { currentColor: false, rgb2hex: false },
} satisfies SvgPlugins[number]

export function minifySvg(svg: string, plugins: SvgPlugins = []): string {
  return optimize(svg, { plugins: [...plugins, colors] }).data
}

// These elements can observe whitespace, raw colors, or non-SVG text rules.
const preserveElements = new Set([
  'animate',
  'animateColor',
  'animateMotion',
  'animateTransform',
  'desc',
  'foreignObject',
  'metadata',
  'script',
  'set',
  'style',
])

export function needsOriginalMarkup(node: XastNode): boolean {
  if (node.type === 'root') {
    const svg = node.children.find(
      child => child.type === 'element' && child.name === 'svg',
    )
    // Symbols without a viewport get their dimensions from the embedding document.
    if (
      svg?.type !== 'element' ||
      !(
        svg.attributes['viewBox'] ||
        (svg.attributes['width'] && svg.attributes['height'])
      )
    ) {
      return true
    }
    return node.children.some(needsOriginalMarkup)
  }
  if (node.type === 'instruction') {
    // Only rewrite documents with ordinary UTF-8 XML declarations.
    return (
      node.name !== 'xml' ||
      (node.value.includes('encoding') &&
        !/encoding\s*=\s*["']utf-8["']/iu.test(node.value))
    )
  }
  if (node.type !== 'element') {
    return false
  }
  return (
    node.name.includes(':') ||
    preserveElements.has(node.name) ||
    Object.keys(node.attributes).some(name => name.startsWith('on')) ||
    node.children.some(needsOriginalMarkup)
  )
}

export async function optimizeSvgAsset(source: Buffer): Promise<Buffer> {
  // SVGO reads UTF-8. Keep other encodings and documents with custom entities intact.
  if (!isUtf8(source) || source.includes(0)) {
    return source
  }
  const svg = source.toString('utf8')
  if (svg.includes('<!DOCTYPE')) {
    return source
  }
  let preserve = false
  const optimized = minifySvg(svg, [
    {
      name: 'checkSvgSemantics',
      fn(root) {
        preserve = needsOriginalMarkup(root)
      },
    },
  ])
  const candidate = Buffer.from(optimized + (svg.endsWith('\n') ? '\n' : ''))
  if (preserve || candidate.length >= source.length) {
    return source
  }
  const { assertSameSvgPixels } = await import('./pixels.mts')
  await assertSameSvgPixels(source, candidate)
  return candidate
}
