import { readFile } from 'node:fs/promises'

import {
  bundleHeaderClient,
  commandTemplate,
  escapeText,
  terminalShell,
} from './help-preview.mts'
import { previewCsvMarkup } from './preview-csv.mts'
import {
  compareImageFiles,
  imageCsv,
  imageTable,
} from '../../../src/commands/optimize/images/report.mts'
import { screenTitles } from '../../../src/utils/terminal/screen-titles.mts'

import type { ImageResult } from '../../../src/commands/optimize/images/report.mts'

// Byte counts from a real run. Thumbnails use the checked-in Socket artwork.
const sizes: Array<[string, number, number]> = [
  ['PNG/socket-logo-black.png', 268569, 224898],
  ['PNG/socket-logo-color-on-dark.png', 307719, 280323],
  ['PNG/socket-logo-color-on-light.png', 302345, 272092],
  ['PNG/socket-logo-cream.png', 275683, 238436],
  ['PNG/socket-shield-black.png', 63014, 50870],
  ['PNG/socket-shield-color.png', 85638, 67658],
  ['PNG/socket-shield-cream.png', 64195, 53506],
  ['SVG/socket-logo-black.svg', 5585, 5542],
  ['SVG/socket-logo-color-on-dark.svg', 5781, 5754],
  ['SVG/socket-logo-color-on-light.svg', 5781, 5736],
  ['SVG/socket-logo-cream.svg', 5585, 5563],
  ['SVG/socket-shield-black.svg', 1245, 1220],
  ['SVG/socket-shield-color.svg', 1441, 1414],
  ['SVG/socket-shield-cream.svg', 1245, 1223],
]

export const imageCommand = 'socket optimize --images ./logos'
export const sampleImages: ImageResult[] = sizes
  .map<ImageResult>(([file, before, after]) => ({
    file: 'logos/' + file,
    before,
    after,
    status: 'preview',
    message: '0 changed pixels',
  }))
  .sort(compareImageFiles)
export const sampleTable = imageTable(sampleImages, false, 'logos')

const artwork = readFile(
  new URL('../../../assets/socket-combomark-dark.svg', import.meta.url),
  'utf8',
)

function previewKey(file: string) {
  return file
    .split('/')
    .at(-1)!
    .replace(/\.(?:png|svg)$/u, '')
}

export async function sampleImageSource(file: string) {
  let svg = await artwork
  const key = previewKey(file)
  if (key.includes('-shield-')) {
    svg = svg
      .replace(/viewBox="[^"]+"/u, 'viewBox="-2.4 3.35 24 30"')
      .replace(/<g data-socket-layer="text"[\s\S]*?<\/g>/u, '')
  }
  if (key.endsWith('-black') || key.endsWith('-cream')) {
    const black = key.endsWith('-black')
    const ink = black ? '#161619' : '#f7f3ef'
    svg = svg
      .replaceAll('#f7f3ef', ink)
      .replace('url(#socket-brand-gradient)', ink)
      .replace(
        'data-socket-layer="bolt" fill="#fff"',
        `data-socket-layer="bolt" fill="${black ? '#fff' : '#161619'}"`,
      )
  } else if (key.endsWith('-on-light')) {
    svg = svg.replaceAll('#f7f3ef', '#161619')
  }
  const box = /viewBox="([^"]+)"/u.exec(svg)![1]!.split(' ')
  const width = Math.round(Number(box[2]))
  const height = Math.round(Number(box[3]))
  return Buffer.from(
    svg.replace('<svg ', `<svg width="${width}" height="${height}" `),
  )
}

export async function buildImagePreview() {
  const [shell, style, client] = await Promise.all([
    commandTemplate(screenTitles.images).then(terminalShell),
    readFile(new URL('image-preview.css', import.meta.url), 'utf8'),
    bundleHeaderClient('image-preview.mjs'),
  ])
  const { detail, headers, rows, summary } = sampleTable
  const options = rows.map(
    (row, index) =>
      `<div id="row-${index}" class="report-row" role="option" aria-selected="${index === 0}" data-detail="${escapeText(detail(index))}" data-preview-key="${previewKey(sampleImages[index]!.file)}">${escapeText(row.join('  '))}</div>`,
  )
  const images = [...new Set(sampleImages.map(({ file }) => previewKey(file)))]
  const thumbnails = await Promise.all(
    images.map(async key => {
      const image = await sampleImageSource(key)
      return `<img data-preview="${key}" src="data:image/svg+xml;base64,${image.toString('base64')}" alt=""${key === images[0] ? '' : ' hidden'}>`
    }),
  )
  const markup = `<div class="shell">
    <fieldset id="view" class="image-report">
      <legend>${screenTitles.images} · ${escapeText(summary)}</legend>
      <button class="header-command" type="button"><b>${imageCommand}</b><span role="status"></span></button>
      <div class="image-report-body">
      <div id="grid">
        <div id="headings">${escapeText(headers.join('  '))}</div>
        <div id="list" role="listbox" aria-label="Image files, sizes in bytes" aria-activedescendant="row-0" tabindex="0">${options.join('')}</div>
      </div>
      <section id="image-preview" aria-labelledby="image-preview-title">
        <div class="image-preview-header">
          <span id="image-preview-title">Image preview</span>
          <span class="image-preview-zoom">
            <button type="button" id="image-zoom-out" aria-label="Zoom out" title="Zoom out (−)">−</button>
            <button type="button" id="image-zoom-in" aria-label="Zoom in" title="Zoom in (+)">+</button>
          </span>
        </div>
        <div id="image-preview-size" role="status"></div>
        <div id="image-preview-art">${thumbnails.join('')}</div>
        <div id="detail" aria-live="polite">${escapeText(detail(0))}</div>
      </section>
      </div>
      ${previewCsvMarkup(imageCsv(sampleImages))}
    </fieldset>
    <button id="again" hidden>$ ${imageCommand} ↵</button>
  </div>`
  return shell
    .replace('</style>', () => style + '</style>')
    .replace('HELP_PREVIEW', () => markup)
    .replace('HELP_BEHAVIOR', () => client)
    .replace('HEADER_SHEET', '')
}
