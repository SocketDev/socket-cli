import { readFile } from 'node:fs/promises'

import { bundleHeaderClient, commandView, escapeText } from './help-preview.mts'
import {
  compareImageFiles,
  imageCsv,
  imageTable,
} from '../../../src/commands/optimize/images/report.mts'
import { reportLabels } from '../../../src/utils/terminal/report-actions.mts'
import { screenTitles } from '../../../src/utils/terminal/screen-titles.mts'

import type {
  ImageResult,
  UpdateImage,
} from '../../../src/commands/optimize/images/report.mts'

// Mix measured savings with examples of files the CLI leaves alone.
const sizes: Array<[string, number, number, ImageResult['status']?, string?]> =
  [
    ['PNG/socket-logo-black.png', 268569, 224898],
    ['PNG/socket-logo-color-on-dark.png', 307719, 280323],
    [
      'PNG/socket-logo-color-on-light.png',
      302345,
      302345,
      'unchanged',
      'No smaller verified file.',
    ],
    ['PNG/socket-shield-color.png', 85638, 67658],
    ['PNG/socket-shield-cream.png', 64195, 53506],
    ['SVG/socket-logo-black.svg', 5585, 5542],
    ['SVG/socket-logo-color-on-dark.svg', 5781, 5754],
    [
      'SVG/socket-logo-cream.svg',
      5585,
      5585,
      'skipped',
      'Socket can’t check fonts in SVG text.',
    ],
    [
      'SVG/socket-shield-black.svg',
      1245,
      1245,
      'error',
      'SVG pixels changed at 2×. Kept the original.',
    ],
    ['SVG/socket-shield-cream.svg', 1245, 1223],
  ]

export const imageCommand = 'socket optimize --images'
export const sampleImages: ImageResult[] = sizes
  .map<ImageResult>(
    ([
      file,
      before,
      after,
      status = 'preview',
      message = '0 changed pixels',
    ]) => ({
      file: 'logos/' + file,
      before,
      after,
      status,
      message,
    }),
  )
  .sort(compareImageFiles)
export const sampleTable = imageTable(
  sampleImages,
  false,
  'logos',
  'interactive',
)

// A long list lets the preview exercise scrolling without embedding more artwork.
export const scrollImages = [
  ...sampleImages,
  ...Array.from({ length: 50 }, (_, i) => {
    const row = sampleImages[i % sampleImages.length]!
    return {
      ...row,
      file: row.file.replace('socket-', 'socket-web' + (i + 1) + '-'),
      before: row.before + (i + 1) * 1200,
      after: row.after + (i + 1) * 1200,
    }
  }),
].sort(compareImageFiles)

function savedRows(rows: readonly ImageResult[], index?: number) {
  return rows.map<ImageResult>((row, i) =>
    row.status === 'preview' && (index === undefined || i === index)
      ? { ...row, status: 'saved' }
      : row,
  )
}
export const appliedImages = savedRows(sampleImages)

// The terminal mockup can export a real CSV. Image saves change sample rows only.
export function sampleImageSession() {
  let rows = sampleImages
  const update: UpdateImage = async (index, action) => {
    if (action !== 'check') {
      rows = savedRows(rows, action === 'all' ? undefined : index)
    }
    return imageTable(rows, false, 'logos', 'interactive')
  }
  return {
    update,
    get rows() {
      return rows
    },
  }
}

const artwork = readFile(
  new URL('../../../assets/socket-combomark-dark.svg', import.meta.url),
  'utf8',
)

function previewKey(file: string) {
  return file
    .split('/')
    .at(-1)!
    .replace(/^socket-web\d+-/u, 'socket-')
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

export async function buildImagePreview(
  rows: readonly ImageResult[] = scrollImages,
  source = sampleImageSource,
) {
  const [css, client] = await Promise.all([
    readFile(new URL('image-preview.css', import.meta.url), 'utf8'),
    bundleHeaderClient('report-frame.mjs'),
  ])
  const { summary } = imageTable(rows, false, 'logos', 'interactive')
  const data = {
    images: rows,
    csv: imageCsv(rows).split('\r\n'),
    savedCsv: imageCsv(savedRows(rows)).split('\r\n'),
  }
  const options = rows.map(
    ({ file }, index) =>
      `<div id="row-${index}" class="report-row" role="option" aria-selected="${index === 0}" data-preview-key="${previewKey(file)}"></div>`,
  )
  const images = [...new Set(rows.map(({ file }) => previewKey(file)))]
  const thumbnails = await Promise.all(
    images.map(async key => {
      const image = await source(key)
      return `<img data-preview="${key}" src="data:image/svg+xml;base64,${image.toString('base64')}" alt=""${key === images[0] ? '' : ' hidden'}>`
    }),
  )
  const body = `<div class="image-report-body">
      <div id="image-table" data-run="${escapeText(JSON.stringify(data))}">
        <div id="headings"></div>
        <div id="image-rows">
          <div id="grid" class="terminal-scroll">
            <div id="list" role="listbox" aria-label="Image files, sizes in KB" aria-activedescendant="row-0" tabindex="0">${options.join('')}</div>
          </div>
          <div id="image-reason" role="dialog" class="terminal-scroll" hidden></div>
        </div>
      </div>
      <section id="image-preview" aria-labelledby="image-preview-title">
        <div class="image-preview-header">
          <span id="image-preview-title">${reportLabels.imagePreview}</span>
          <span class="image-preview-zoom">
            <button type="button" id="image-zoom-out" data-shortcut="minus" aria-label="Zoom out" title="Zoom out (−)">−</button>
            <button type="button" id="image-zoom-in" data-shortcut="plus" aria-label="Zoom in" title="Zoom in (+)">+</button>
          </span>
        </div>
        <div id="image-preview-size" role="status"></div>
        <div id="image-preview-art">${thumbnails.join('')}</div>
        <div id="detail" class="terminal-scroll" aria-live="polite"></div>
        <div role="status" id="image-action" hidden></div>
      </section>
      </div>`
  const table = imageTable(rows, false, 'logos')
  const printed = [
    table.headers.join('  '),
    ...table.rows.map(row => row.join('  ')),
    ...rows.flatMap((row, i) =>
      row.status === 'skipped' || row.status === 'error'
        ? [table.detail(i, ' · ')]
        : [],
    ),
    table.summary,
  ]
  if (rows.some(row => row.status === 'preview')) {
    printed.push('Use --write to apply these changes.')
  }
  printed.push('Use --csv <path.csv> to save the report.')
  return await commandView({
    npmOutput: '<pre>' + escapeText(printed.join('\n')) + '</pre>',
    body,
    client,
    command: imageCommand,
    css,
    csv: imageCsv(rows),
    footerAction:
      '<button type="button" id="save-all" aria-keyshortcuts="s" hidden></button>',
    label: screenTitles.images + ' · ' + summary,
    report: 'images',
    title: screenTitles.images,
  })
}
