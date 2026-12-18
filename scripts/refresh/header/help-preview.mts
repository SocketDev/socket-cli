import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync, gzipSync } from 'node:zlib'

import { babel } from '@rollup/plugin-babel'
import jsonPlugin from '@rollup/plugin-json'
import { rollup } from 'rollup'

import { readHelpCatalog } from './help-commands.mts'
import { SEA_VERSION } from '../../../src/sea/version.mts'
import {
  copyFeedbackMs,
  headerImageColumns,
  headerInkColumns,
  headerLogoGap,
  sheetPatch,
} from '../../../src/utils/terminal/header/art.mts'
import { headerLabels } from '../../../src/utils/terminal/header/metadata.mts'
import { sheetUrl } from '../../../src/utils/terminal/header/sheet.mts'
import sprites from '../../../src/utils/terminal/header/sprites.generated.json' with {
  type: 'json',
}
import {
  commandColumns,
  commandDetailGuide,
  commandDetailLayout,
  commandStackWidth,
} from '../../../src/utils/terminal/help/commands.mts'
import { helpPalette } from '../../../src/utils/terminal/help/palette.mts'
import { screenTitles } from '../../../src/utils/terminal/screen-titles.mts'

export function helpPaletteCss(theme: keyof typeof helpPalette) {
  const { accent, border, fill, hover, shortcut } = helpPalette[theme]
  return `--console-accent: ${accent};
  --console-focus: ${border};
  --console-hover: ${hover};
  --console-selection: ${fill};
  --console-shortcut: ${shortcut};`
}

const read = (name: string) => readFile(new URL(name, import.meta.url), 'utf8')
export const escapeText = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

// Embed the losslessly optimized socket.dev/favicon-{size}.png files so
// standalone previews work offline on standard and high-density displays.
export async function renderFavicons() {
  const icons = await Promise.all(
    ['16x16', '32x32'].map(async size => {
      const file = new URL(
        `../../../assets/socket-favicon-${size}.png`,
        import.meta.url,
      )
      const data = await readFile(file, 'base64')
      return `<link rel="icon" type="image/png" sizes="${size}" href="data:image/png;base64,${data}">`
    }),
  )
  return icons.join('\n')
}

export async function bundleHeaderClient(
  entry:
    | 'editor-client.mjs'
    | 'help-preview.mjs'
    | 'image-preview.mjs'
    | 'report-frame.mjs',
) {
  const bundle = await rollup({
    input: fileURLToPath(new URL(entry, import.meta.url)),
    plugins: [
      (jsonPlugin as unknown as typeof jsonPlugin.default)(),
      babel({
        babelHelpers: 'bundled',
        babelrc: false,
        configFile: false,
        extensions: ['.mts'],
        presets: ['@babel/preset-typescript'],
      }),
    ],
  })
  try {
    const { output } = await bundle.generate({ format: 'es' })
    return output[0].code
  } finally {
    await bundle.close()
  }
}

export async function renderSections() {
  const catalog = await readHelpCatalog()
  return Object.entries(catalog)
    .map(([name, commands], i) => {
      const rows = Object.entries(commands)
        .map(([command, description]) => {
          const { columns, rows: detailRows } = commandDetailLayout(command)
          const details = detailRows
            .map(({ description, label, leader, stacked, startsFlags }) => {
              const layout = stacked ? ' class="detail-stacked"' : ''
              const flagGroup = startsFlags ? ' data-starts-flags' : ''
              return `<div${layout}${flagGroup}><dt>${escapeText(label)}<span class="detail-leader" aria-hidden="true">${leader}</span></dt><dd>${escapeText(description)}</dd></div>`
            })
            .join('')
          return `<details name="help-commands" data-cmd="${escapeText(command)}"><summary>socket ${escapeText(command)}<span>${escapeText(description)}</span></summary><dl style="--detail-columns:${columns}ch">${details}</dl></details>`
        })
        .join('')
      return `<details name="help-sections"${i === 0 ? ' open' : ''}><summary>${escapeText(name)}</summary><div class="commands">${rows}</div></details>`
    })
    .join('')
}

// Browsers can stream gzip. Keep the CLI's exact delta bytes and block order.
function browserBlocks(blocks: string[]) {
  return blocks.map(block =>
    gzipSync(brotliDecompressSync(Buffer.from(block, 'base64'))).toString(
      'base64',
    ),
  )
}

const previewCommand = 'socket --help'

// Both pages show the same sample session. Never read local credentials or cwd.
export async function previewHeader() {
  const template = await read('help-meta.html')
  return template
    .replace('CLI_VERSION', escapeText(SEA_VERSION))
    .replaceAll('HEADER_COMMAND', previewCommand)
    .replaceAll('HEADER_DOT', headerLabels.dot)
    .replace('HEADER_DISABLED', headerLabels.disabled)
    .replace('HEADER_NO_ORG', headerLabels.noOrg)
}

export async function terminalShell(template: string) {
  const [styles, copy, favicons, themeInit, themeButton] = await Promise.all([
    read('help-preview.css'),
    read('copy-command.js'),
    renderFavicons(),
    read('theme.js'),
    read('theme-icons.html'),
  ])
  return template
    .replace('THEME_INIT', () => themeInit)
    .replace('THEME_BUTTON', () => themeButton)
    .replace('HEADER_FAVICONS', () => favicons)
    .replace('HELP_STYLES', () =>
      styles
        .replace('HELP_DARK_PALETTE', helpPaletteCss('dark'))
        .replace('HELP_LIGHT_PALETTE', helpPaletteCss('light'))
        .replaceAll('COMMAND_DETAIL_GUIDE', commandDetailGuide)
        .replace('COMMAND_COLUMNS', String(commandColumns))
        .replace('COMMAND_STACK_WIDTH', String(commandStackWidth))
        .replace('HEADER_IMAGE_COLUMNS', String(headerImageColumns))
        .replace('HEADER_LOGO_GAP', String(headerLogoGap))
        .replace(
          'HEADER_IMAGE_MARGIN',
          String(
            headerInkColumns(sprites.width, sprites.light.right) -
              headerImageColumns,
          ),
        )
        .replace('HEADER_IMAGE_ASPECT', `${sprites.width} / ${sprites.height}`),
    )
    .replace(
      'HEADER_COPY',
      () => `const copyFeedbackMs = ${copyFeedbackMs}\n${copy}`,
    )
}

export async function renderHelpPreview(template: string, editable: boolean) {
  const [shell, markup, meta, body, behavior, sections, sheet] =
    await Promise.all([
      terminalShell(template),
      read('help-preview.html'),
      previewHeader(),
      editable ? '' : read('help-sections.html'),
      editable ? '' : bundleHeaderClient('help-preview.mjs'),
      editable ? '' : renderSections(),
      editable ? '' : readFile(sheetUrl, 'base64'),
    ])
  const { crops, dots, masks, opening, ...layout } = sprites
  const compact = sheetPatch(crops, 60)
  const lightMasks = editable
    ? ''
    : JSON.stringify({
        frameCount: masks.frameCount,
        framesPerBlock: masks.framesPerBlock,
        shield: browserBlocks(masks.shield),
        word: browserBlocks(masks.word),
      })
  const logo = editable
    ? '<div class="logo-slot"><svg id="header-logo" class="logo" role="img" aria-label="Socket logo"></svg></div>'
    : `<canvas class="logo" width="${layout.width}" height="${layout.height}" role="img" aria-label="Socket logo" data-layout='${JSON.stringify({ ...layout, compact })}' style="--still:url(data:image/png;base64,${dots})"></canvas>`
  const preview = markup
    .replace('PREVIEW_LOGO', () => logo)
    .replace('HELP_META', () => meta)
    .replace(
      'PREVIEW_OPEN',
      editable
        ? '<details id="view" class="settings-group shape-section" data-panel="console-demo" open><summary>Preview</summary><div class="console-content">'
        : '<fieldset id="view"><legend>Help</legend>',
    )
    .replace('PREVIEW_CLOSE', editable ? '</div></details>' : '</fieldset>')
    .replace('HELP_BODY', () => body.replace('HELP_SECTIONS', () => sections))
    .replace(
      'REOPEN_BUTTON',
      editable
        ? ''
        : `<button id="again" hidden>$ ${previewCommand} ↵</button>`,
    )
  return (
    shell
      .replace('HELP_PREVIEW', () => preview)
      .replace('HELP_BEHAVIOR', () => behavior)
      // Let the browser parse and paint the entire menu before the large atlas.
      .replace(
        'HEADER_SHEET',
        () =>
          `<script type="application/json" id="header-masks">${lightMasks}</script><script type="application/octet-stream" id="header-sheet">${sheet}</script>`,
      )
  )
}

export async function commandTemplate(title: string) {
  const template = await read('../../../dev/preview/command/help.html')
  const grips = ['left', 'right', 'top', 'bottom'].map(
    side =>
      `<div class="resize-grip" data-side="${side}" role="separator" aria-label="Resize ${side} edge" title="Drag or use arrow keys to resize" aria-orientation="${side === 'left' || side === 'right' ? 'vertical' : 'horizontal'}" aria-controls="console" tabindex="0"></div>`,
  )
  return template
    .replace('PREVIEW_TITLE', escapeText(title))
    .replace('RESIZE_GRIPS', () => grips.join(''))
}

export async function buildStandaloneHelp() {
  return await renderHelpPreview(
    await commandTemplate(screenTitles.help),
    false,
  )
}
