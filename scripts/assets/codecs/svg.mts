import { isUtf8 } from 'node:buffer'

import { optimize } from 'svgo/browser'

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

// Return the first reason so the report can explain a skip without parsing twice.
export function svgSkipReason(
  node: XastNode,
  staticOnly: boolean,
): string | undefined {
  if (node.type === 'root') {
    const svg = node.children.find(
      child => child.type === 'element' && child.name === 'svg',
    )
    if (
      svg?.type !== 'element' ||
      !(
        svg.attributes['viewBox'] ||
        (svg.attributes['width'] && svg.attributes['height'])
      )
    ) {
      return 'The SVG has no viewBox or fixed size.'
    }
  } else if (node.type === 'instruction') {
    if (
      node.name !== 'xml' ||
      (node.value.includes('encoding') &&
        !/encoding\s*=\s*["']utf-8["']/iu.test(node.value))
    ) {
      return 'Socket can’t check this XML instruction.'
    }
    return undefined
  } else if (node.type === 'element') {
    if (node.name.includes(':')) {
      return 'Socket can’t check namespaced SVG tags.'
    }
    if (preserveElements.has(node.name)) {
      return `Socket can’t check SVGs with <${node.name}> tags.`
    }
    const names = Object.keys(node.attributes)
    if (names.some(name => name.startsWith('on'))) {
      return 'Socket can’t check SVG event handlers.'
    }
    if (staticOnly) {
      // WASM has no system fonts or linked assets.
      if (node.name === 'text') {
        return 'Socket can’t check fonts in SVG text.'
      }
      if (['image', 'feImage', 'use', 'filter'].includes(node.name)) {
        return `Socket can’t check SVGs with <${node.name}> tags.`
      }
      if (names.includes('style')) {
        return 'Socket can’t check inline SVG styles.'
      }
      if (names.some(name => name.endsWith('href'))) {
        return 'Socket can’t check links in this SVG.'
      }
    }
  } else {
    return undefined
  }
  for (const child of node.children) {
    const reason = svgSkipReason(child, staticOnly)
    if (reason) {
      return reason
    }
  }
  return undefined
}

export function needsOriginalMarkup(node: XastNode): boolean {
  return Boolean(svgSkipReason(node, false))
}

export function svgCandidate(source: Buffer, staticOnly = false) {
  const result = checkSvg(source, staticOnly)
  return typeof result === 'string' ? undefined : result
}

export function checkSvg(source: Buffer, staticOnly: boolean): Buffer | string {
  // SVGO reads UTF-8. Keep other encodings and documents with custom entities intact.
  if (!isUtf8(source) || source.includes(0)) {
    return 'Socket only checks SVGs in UTF-8.'
  }
  const svg = source.toString('utf8')
  if (svg.includes('<!DOCTYPE')) {
    return 'Socket can’t check SVGs with a DOCTYPE.'
  }
  let reason: string | undefined
  const optimized = minifySvg(svg, [
    {
      name: 'checkSvgSemantics',
      fn(root) {
        reason = svgSkipReason(root, staticOnly)
        if (staticOnly && !reason) {
          // Only trim redundant separators and leading zeros. Never round coordinates.
          return {
            element: {
              enter(node) {
                const d = node.attributes['d']
                if (node.name === 'path' && d && !/[aA]/u.test(d)) {
                  node.attributes['d'] = d
                    .replace(/([MmLlHhVvCcSsQqTtZz,\s-])0\./gu, '$1.')
                    .replace(/\s([MmLlHhVvCcSsQqTtZz])/gu, '$1')
                }
              },
            },
          }
        }
        return undefined
      },
    },
  ])
  const candidate = Buffer.from(optimized + (svg.endsWith('\n') ? '\n' : ''))
  if (reason) {
    return reason
  }
  return candidate.length < source.length ? candidate : source
}
