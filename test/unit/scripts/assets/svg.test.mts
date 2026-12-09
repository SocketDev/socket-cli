import { expect, it } from 'vitest'

import { assertSameSvgPixels } from '../../../../scripts/assets/pixels.mts'
import { optimizeSvgAsset } from '../../../../scripts/assets/svg.mts'

it('compresses static SVG once without changing IDs, text layout, or image references', async () => {
  const source =
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="32">
    <title>Accessible title</title>
    <text id="caption" fill="#ffffff" xml:space="preserve"> a  b </text>
    <image href="data:image/svg+xml;base64,PHN2Zy8+"/>
  </svg>\n`)
  const result = await optimizeSvgAsset(source)
  expect(result.length).toBeLessThan(source.length)
  expect(result.toString()).toContain('<title>Accessible title</title>')
  expect(result.toString()).toContain(
    'id="caption" fill="#fff" xml:space="preserve"> a  b </text>',
  )
  expect(result.toString()).toContain(
    '<image href="data:image/svg+xml;base64,PHN2Zy8+"/>',
  )
  expect(await optimizeSvgAsset(result)).toBe(result)
})

it.each([
  '<foreignObject><pre>  Hello  </pre></foreignObject>',
  '<style>[fill="#ffffff"]{opacity:0}</style><path fill="#ffffff"/>',
  '<animate attributeName="x" values="0;1"/>',
  '<metadata>  author information  </metadata>',
])('keeps markup with observable SVG structure intact', async content => {
  const source = Buffer.from(
    `<svg width="10" height="10">\n  ${content}\n</svg>`,
  )
  expect(await optimizeSvgAsset(source)).toBe(source)
})

const pixel = (x: number, opacity = 1) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect x="${x}" y="1" width="1" height="1" fill="white" opacity="${opacity}" shape-rendering="crispEdges"/></svg>`

it('reports a changed alpha byte with its scale and pixel coordinates', async () => {
  await expect(
    assertSameSvgPixels(pixel(1), pixel(1, 254 / 255)),
  ).rejects.toThrow(/1×.*\(1, 1\).*BlazeDiff/)
})

it('catches an edge that moves only at double density', async () => {
  await expect(assertSameSvgPixels(pixel(0.1), pixel(0.4))).rejects.toThrow(
    /2×.*BlazeDiff/,
  )
})

it('rejects a changed canvas size', async () => {
  const svg = pixel(0)
  await expect(
    assertSameSvgPixels(svg, svg.replace('width="4"', 'width="5"')),
  ).rejects.toThrow('dimensions changed')
})

it('preserves SVG symbols that rely on an external viewport', async () => {
  const source = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="icon"><path fill="#ffffff"/></symbol></svg>',
  )
  expect(await optimizeSvgAsset(source)).toBe(source)
})
