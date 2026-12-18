import { readFile } from 'node:fs/promises'

import {
  bundleHeaderClient,
  commandTemplate,
  escapeText,
  terminalShell,
} from './help-preview.mts'
import {
  compareImageFiles,
  imageCsv,
  imageTable,
} from '../../../src/commands/optimize/images/report.mts'
import { reportLabels } from '../../../src/commands/optimize/images/view.mts'
import { screenTitles } from '../../../src/utils/terminal/screen-titles.mts'

import type { ImageResult } from '../../../src/commands/optimize/images/report.mts'

// Byte counts from a real run. Do not embed local paths or ship images.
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

export async function buildImagePreview() {
  const [shell, style, client] = await Promise.all([
    commandTemplate(screenTitles.images).then(terminalShell),
    readFile(new URL('image-preview.css', import.meta.url), 'utf8'),
    bundleHeaderClient('image-preview.mjs'),
  ])
  const { detail, headers, rows, summary } = sampleTable
  const options = rows.map(
    (row, index) =>
      `<div id="row-${index}" class="report-row" role="option" aria-selected="${index === 0}" data-detail="${escapeText(detail(index))}">${escapeText(row.join('  '))}</div>`,
  )
  const markup = `<div class="shell">
    <fieldset id="view" class="image-report">
      <legend>${screenTitles.images} · ${escapeText(summary)}</legend>
      <button class="header-command" type="button"><b>${imageCommand}</b><span role="status"></span></button>
      <div id="grid">
        <div id="headings">${escapeText(headers.join('  '))}</div>
        <div id="list" role="listbox" aria-label="Image files, sizes in bytes" aria-activedescendant="row-0" tabindex="0">${options.join('')}</div>
      </div>
      <div id="details">${reportLabels.details}</div>
      <div id="detail" aria-live="polite">${escapeText(detail(0))}</div>
      <button id="export" type="button">${reportLabels.export}</button>
      <input id="destination" aria-label="Save CSV" autocomplete="off" spellcheck="false" maxlength="4096" hidden>
      <div id="hint" role="status" hidden></div>
      <div class="keys"></div>
      <a id="download" hidden href="data:text/csv;charset=utf-8,${encodeURIComponent(imageCsv(sampleImages))}"></a>
    </fieldset>
    <button id="again" hidden>$ ${imageCommand} ↵</button>
  </div>`
  return shell
    .replace('</style>', () => style + '</style>')
    .replace('HELP_PREVIEW', () => markup)
    .replace('HELP_BEHAVIOR', () => client)
    .replace('HEADER_SHEET', '')
}
