import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync, gzipSync } from 'node:zlib'

import { babel } from '@rollup/plugin-babel'
import jsonPlugin from '@rollup/plugin-json'
import { rollup } from 'rollup'

import { readHelpCatalog } from './help-commands.mts'
import { previewFooter } from './preview-csv.mts'
import pkg from '../../../package.json' with { type: 'json' }
import { SEA_VERSION } from '../../../src/sea/version.mts'
import {
  copyFeedbackMs,
  headerImageColumns,
  headerLogoGap,
  sheetPatch,
} from '../../../src/utils/terminal/header/art.mts'
import { blockTiles } from '../../../src/utils/terminal/header/block-grid.mts'
import {
  blockLogoGap,
  unicodeBlockArtwork,
} from '../../../src/utils/terminal/header/block-logo.mts'
import {
  formatAsciiHeader,
  formatHeaderStatus,
  headerLabels,
} from '../../../src/utils/terminal/header/metadata.mts'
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
import {
  helpPalette,
  terminalColors,
  terminalScrollbar,
} from '../../../src/utils/terminal/help/palette.mts'
import {
  legendGap,
  panelGutter,
} from '../../../src/utils/terminal/help/resize.mts'
import {
  reportPaneGap,
  reportPaneHeight,
  reportPanePercent,
} from '../../../src/utils/terminal/report-layout.mts'
import { screenTitles } from '../../../src/utils/terminal/screen-titles.mts'

export function helpPaletteCss(theme: keyof typeof helpPalette) {
  const { accent, border, fill, hover, pressed, shortcut } = helpPalette[theme]
  return `--console-accent: ${accent};
  --console-focus: ${border};
  --console-hover: ${hover};
  --console-selection: ${fill};
  --console-pressed: ${pressed};
  --console-shortcut: ${shortcut};`
}

const read = (name: string) => readFile(new URL(name, import.meta.url), 'utf8')
export const escapeText = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

export function previewChoices(
  labelId: string,
  choices: ReadonlyArray<{ label: string; commands?: readonly string[] }>,
) {
  const groupId = escapeText(labelId)
  const rows = choices
    .map(({ commands, label }, index) => {
      const id = `${groupId}-choice-${index}`
      const detail = commands?.length
        ? `<span id="${id}-commands" class="preview-choice-detail">${commands.map(command => '<code>' + escapeText(command) + '</code>').join(', ')}</span>`
        : ''
      return `<button type="button" class="preview-choice" role="radio" aria-checked="${index === 0}" tabindex="${index === 0 ? 0 : -1}" aria-labelledby="${id}"${detail ? ` aria-describedby="${id}-commands"` : ''}>
        <span class="preview-choice-mark" aria-hidden="true">❯</span> <span id="${id}">${escapeText(label)}</span>
        ${detail}
      </button>`
    })
    .join('')
  return `<div class="preview-choices" role="radiogroup" aria-labelledby="${groupId}">${rows}</div>`
}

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
    | 'login-preview.mjs'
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
function previewStatus(command?: string) {
  return formatHeaderStatus({
    command: command && `<b>${escapeText(command)}</b>`,
    version: `<b>v${escapeText(SEA_VERSION)}</b>`,
    token: `<span class="bad">${headerLabels.disabled}</span>`,
    unsetColor: text => `<span class="unset">${escapeText(text)}</span>`,
  })
}

export async function previewHeader(command = previewCommand) {
  const template = await read('help-meta.html')
  return template
    .replace('HEADER_STATUS', previewStatus())
    .replaceAll('HEADER_COMMAND', () => escapeText(command))
    .replaceAll('HEADER_DOT', headerLabels.dot)
}

export function previewHeaderRow(logo: string, meta: string) {
  return `<div class="head terminal-scroll">${logo}${meta}</div>`
}

export function previewMatchesDesign(design: object, motionHash: string) {
  const hash = createHash('sha256').update(JSON.stringify(design)).digest('hex')
  return (
    sprites.designHash === hash &&
    Reflect.get(sprites, 'motionHash') === motionHash
  )
}

function previewCanvas(editable = false) {
  const { crops, dots, masks, opening, ...layout } = sprites
  const compact = sheetPatch(crops, 60)
  return `<canvas class="logo"${editable ? ' id="generated-header-logo" hidden' : ''} width="${layout.width}" height="${layout.height}" role="img" aria-label="Socket logo" data-layout='${JSON.stringify({ ...layout, compact })}' style="--still:url(data:image/png;base64,${dots})"></canvas>`
}

let previewSheet: Promise<string> | undefined

export async function previewAnimationAssets() {
  return await (previewSheet ??= (async () => {
    const { masks } = sprites
    const lightMasks = JSON.stringify({
      frameCount: masks.frameCount,
      framesPerBlock: masks.framesPerBlock,
      shield: browserBlocks(masks.shield),
      word: browserBlocks(masks.word),
    })
    const sheet = await readFile(sheetUrl, 'base64')
    return `<script type="application/json" id="header-masks">${lightMasks}</script><script type="application/octet-stream" id="header-sheet">${sheet}</script>`
  })())
}

const terminalStyles = `
  ${Object.entries(terminalColors)
    .map(([role, value]) => `--console-${role}: ${value};`)
    .join('\n  ')}
  --panel-gutter: ${panelGutter.pixels}px;
  --legend-gap: ${legendGap}ch;
  --pane-gap: ${reportPaneGap}ch;
  --pane-width: ${reportPanePercent}%;
  --table-height: ${reportPaneHeight.table}%;
  --image-height: ${reportPaneHeight.images}%;
  --image-detail-height: ${reportPaneHeight.imageDetails}%;
  --scrollbar-gutter: ${terminalScrollbar.gutter}ch;
  --scrollbar-thumb: ${terminalScrollbar.thumb};
  --scrollbar-track: ${terminalScrollbar.track};`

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
        .replace('TERMINAL_STYLES', terminalStyles)
        .replace('HELP_DARK_PALETTE', helpPaletteCss('dark'))
        .replace('HELP_LIGHT_PALETTE', helpPaletteCss('light'))
        .replaceAll('COMMAND_DETAIL_GUIDE', commandDetailGuide)
        .replace('COMMAND_COLUMNS', String(commandColumns))
        .replace('COMMAND_STACK_WIDTH', String(commandStackWidth))
        .replace('HEADER_IMAGE_COLUMNS', String(headerImageColumns))
        .replace('HEADER_LOGO_GAP', String(headerLogoGap))
        .replace('HEADER_IMAGE_ASPECT', `${sprites.width} / ${sprites.height}`),
    )
    .replace(
      'HEADER_COPY',
      () => `const copyFeedbackMs = ${copyFeedbackMs}\n${copy}`,
    )
}

// Leave the bolt open in the same 11 × 9 grid the terminal draws.
export function blockIconPath() {
  // Draw adjacent blocks as one path segment per run.
  const runs: Array<{ x: number; y: number; width: number }> = []
  const tiles = blockTiles(unicodeBlockArtwork, 2, 3)
    .filter(tile => tile.kind === 'shield')
    .sort((a, b) => a.y - b.y || a.x - b.x)
  for (const { x, y } of tiles) {
    const last = runs.at(-1)
    if (last && last.y === y && last.x + last.width === x) {
      last.width++
    } else {
      runs.push({ x, y, width: 1 })
    }
  }
  return runs.map(({ width, x, y }) => `M${x} ${y}h${width}v1H${x}Z`).join('')
}

export async function renderDesignerPreview(template: string) {
  const [shell, markup, meta, sheet] = await Promise.all([
    terminalShell(template),
    read('help-preview.html'),
    previewHeader(),
    previewAnimationAssets(),
  ])
  const logo =
    `<div class="preview-mark">${previewCanvas(true)}` +
    '<div class="logo-slot"><svg id="header-logo" class="logo" role="img" aria-label="Socket logo"></svg></div></div>'
  const compact = previewStatus(previewCommand)
  const preview = markup
    .replace('BLOCK_ICON_PATH', blockIconPath())
    .replace('PREVIEW_HEADER', () =>
      previewHeaderRow(
        logo,
        meta + `<div class="compact-header">${compact}</div>`,
      ),
    )
  return shell
    .replace('HEADER_BLOCK_INSET', String(blockLogoGap - headerLogoGap))
    .replace('HELP_PREVIEW', () => preview)
    .replace('HEADER_SHEET', () => sheet)
}

// Every command uses one header, border, title and reopen button.
export async function commandView({
  body,
  client,
  command,
  css = '',
  csv,
  footerAction,
  label,
  npmOutput,
  report = '',
  title,
}: {
  body: string
  client: string
  command: string
  css?: string
  csv?: string
  footerAction?: string
  label?: string
  npmOutput?: string
  report?: string
  title: string
}) {
  const [shell, meta, sheet] = await Promise.all([
    commandTemplate(title).then(terminalShell),
    previewHeader(command),
    previewAnimationAssets(),
  ])
  const npmHeader = formatAsciiHeader({
    version: 'v' + pkg.socket.publish.npm.version,
    account: 'token: (disabled), org: (not set)',
    mark: '*',
    command: command.split(' --', 1)[0]!,
    cwd: '~',
  })
  const markup = `<div class="shell">
    <div id="view"${report ? ` data-report="${escapeText(report)}"` : ''}>
      <pre class="npm-header terminal-scroll">${escapeText(npmHeader)}</pre>
      ${previewHeaderRow(previewCanvas(), meta)}
      <fieldset>
        <legend>${escapeText(label ?? title)}</legend>
        ${body}
        ${previewFooter(csv, footerAction)}
      </fieldset>
      ${npmOutput ? `<div class="npm-output terminal-scroll" tabindex="0" hidden>${npmOutput}</div>` : ''}
    </div>
    <button id="again" hidden>$ ${escapeText(command)} ↵</button>
  </div>`
  return shell
    .replace('</style>', () => css + '</style>')
    .replace('HELP_PREVIEW', () => markup)
    .replace('HELP_BEHAVIOR', () => client)
    .replace('HEADER_SHEET', () => sheet)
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
  const [body, client, sections, catalog] = await Promise.all([
    read('help-sections.html'),
    bundleHeaderClient('help-preview.mjs'),
    renderSections(),
    readHelpCatalog(false),
  ])
  const printed = Object.entries(catalog).map(([heading, commands]) =>
    [
      '  ' + heading,
      ...Object.entries(commands).map(
        ([name, description]) =>
          '    ' + ('socket ' + name).padEnd(commandColumns) + description,
      ),
    ].join('\n'),
  )
  return await commandView({
    npmOutput:
      '<pre>' +
      escapeText(['  ' + pkg.description, ...printed].join('\n\n')) +
      '</pre>',
    body: body.replace('HELP_SECTIONS', () => sections),
    client,
    command: previewCommand,
    label: 'Help',
    title: screenTitles.help,
  })
}
