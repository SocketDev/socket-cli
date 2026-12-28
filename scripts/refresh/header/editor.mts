import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { endianness } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import {
  designPath,
  frameViewBox,
  logoFields,
  logoOutlines,
  readLogo,
  shieldDefinition,
  vectorLogo,
} from './artwork.mts'
import { renderBoltLightDefinitions } from './bolt-light.mts'
import {
  layoutTransforms,
  layouts,
  outlineAlignments,
  outlineParts,
  parseDesign,
  parts,
  renderLogoOutline,
  renderLogoOutlineMask,
  renderShieldGradient,
  renderWordOutlineGradient,
  wordOffset,
  wordRimBleed,
} from './design.mts'
import {
  buildStandaloneHelp,
  bundleHeaderClient,
  previewMatchesDesign,
  renderDesignerPreview,
} from './help-preview.mts'
import { buildLoginPreview } from './login-preview.mts'
import {
  headerMotionFingerprint,
  headerMotionProfile,
} from './motion-asset.mts'
import { previewAnimationAssets } from './preview-sheet.mts'
import { buildScanSetupPreview } from './scan-setup-preview.mts'
import { createEditorServer, reportPage } from './serve-editor.mts'
import { measureTraffic } from './traffic.mts'
import { isMainModule } from '../../lib/is-main-module.mts'

export function renderAppearance(
  appearance: string,
  picker: string,
  part: (typeof outlineParts)[number],
) {
  const name = part === 'shield' ? 'Shield' : 'Letters'
  const group = part + '-outline-alignment'
  const options = outlineAlignments
    .map(alignment => {
      const label = alignment[0]!.toUpperCase() + alignment.slice(1)
      const y = { outward: 5, center: 12, inward: 19 }[alignment]
      return `<label class="effect-toggle" title="${label}">
      <input type="radio" name="${group}" value="${alignment}" aria-label="${label}"/>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2 12h20"/>
        <circle cx="12" cy="${y}" r="4"/>
      </svg>
    </label>`
    })
    .join('')
  const controls =
    picker +
    `
    <span aria-hidden="true">Align</span>
    <fieldset class="outline-alignment" id="${group}" aria-label="NAME outline alignment">
      ${options}
    </fieldset>`
  return appearance
    .replace('OUTLINE_CONTROLS', () => controls)
    .replaceAll('PART', part)
    .replaceAll('NAME', name)
}

export async function buildLogoEditor() {
  const [source, template, client, rawDesign, picker, appearance, sheet] =
    await Promise.all([
      readLogo(),
      readFile(
        new URL('../../../dev/designer/header.html', import.meta.url),
        'utf8',
      ),
      bundleHeaderClient('editor-client.mjs'),
      readFile(designPath, 'utf8'),
      readFile(new URL('outline-color.html', import.meta.url), 'utf8'),
      readFile(new URL('appearance.html', import.meta.url), 'utf8'),
      previewAnimationAssets(),
    ])
  const outlines = logoOutlines(source)
  const fields = await logoFields(source)
  const packed = Object.fromEntries(
    parts.map(part => {
      const field = fields[part]
      const { buffer, byteLength, byteOffset } = field.data
      const view = Buffer.from(buffer, byteOffset, byteLength)
      // Keep the browser format little-endian without copying on common hosts.
      const bytes = endianness() === 'LE' ? view : Buffer.from(view).swap16()
      return [part, { ...field, data: bytes.toString('base64') }]
    }),
  )
  const design = parseDesign(rawDesign)
  // Insert the multi-megabyte sheet after all other substitutions.
  return (await renderDesignerPreview(template))
    .replace('SHIELD_APPEARANCE', () =>
      renderAppearance(appearance, picker, 'shield'),
    )
    .replace('WORD_APPEARANCE', () =>
      renderAppearance(appearance, picker, 'word'),
    )
    .replace('WORD_RIM_STROKE', String(2 * wordRimBleed))
    .replace('BOLT_LIGHT_DEFINITIONS', () => renderBoltLightDefinitions())
    .replace(
      'LOGO_GRADIENTS',
      () => renderShieldGradient() + renderWordOutlineGradient(fields.word),
    )
    .replace('LOGO_OUTLINES', () =>
      outlineParts
        .map(
          part =>
            renderLogoOutlineMask(part, 'outward') +
            renderLogoOutlineMask(part, 'inward') +
            `<g id="${part}-outline">${renderLogoOutline(part)}</g>`,
        )
        .join(''),
    )
    .replace('ORIGINAL_ART', () =>
      (Object.keys(layouts) as Array<keyof typeof layouts>)
        .map(layout => {
          const [x, y, width, height] = frameViewBox(layout).split(' ')
          const svg = Buffer.from(vectorLogo(source, layout)).toString('base64')
          const bounds = `x="${x}" y="${y}" width="${width}" height="${height}"`
          const image = `original-image-${layout}`
          const transforms = layoutTransforms(layout)
          const split = fields.word.x + wordOffset(layout) - 1
          const end = Number(x) + Number(width)
          return `<image id="${image}" ${bounds} href="data:image/svg+xml;base64,${svg}"/>
            <mask id="shield-surface-${layout}" maskUnits="userSpaceOnUse" ${bounds}>
              <g transform="${transforms.shield}"><use href="#shield-contour" fill="white"/><use href="#ref-bolt" fill="black"/></g>
            </mask>
            <clipPath id="original-shield-clip-${layout}">
              <rect x="${x}" y="${y}" width="${split - Number(x)}" height="${height}"/>
            </clipPath>
            <clipPath id="original-word-clip-${layout}">
              <rect x="${split}" y="${y}" width="${end - split}" height="${height}"/>
            </clipPath>
            <mask id="pale-ink-${layout}" maskUnits="userSpaceOnUse" ${bounds} fill="white">
              <use href="#ref-bolt" transform="${transforms.shield}"/>
            </mask>
            <mask id="original-word-ink-${layout}" maskUnits="userSpaceOnUse" ${bounds} fill="white">
              <use href="#ref-word" transform="${transforms.word}"/>
            </mask>
            <g id="original-shield-${layout}">
              <use href="#${image}" clip-path="url(#original-shield-clip-${layout})"/>
              <rect ${bounds} mask="url(#shield-surface-${layout})" fill="url(#original-shield-gleam)"/>
              <rect ${bounds} mask="url(#pale-ink-${layout})" fill="url(#original-gleam)"/>
            </g>
            <g id="original-word-${layout}">
              <use href="#${image}" clip-path="url(#original-word-clip-${layout})"/>
              <rect ${bounds} mask="url(#original-word-ink-${layout})" fill="url(#original-word-gleam)"/>
            </g>`
        })
        .join(''),
    )
    .replace('SHIELD_DEFINITION', () => shieldDefinition(source))
    .replace('LOGO_REFERENCE', () =>
      parts
        .map(part => `<g id="ref-${part}">${outlines[part]!.join('')}</g>`)
        .join(''),
    )
    .replace('FRAME_VIEW_BOXES', () =>
      JSON.stringify(
        Object.fromEntries(
          (Object.keys(layouts) as Array<keyof typeof layouts>).map(layout => [
            layout,
            frameViewBox(layout),
          ]),
        ),
      ),
    )
    .replace('EDITOR_TRAFFIC', () => JSON.stringify(measureTraffic()))
    .replace('EDITOR_SETTINGS', () => JSON.stringify(design))
    .replace(
      'EDITOR_GENERATED_MATCH',
      String(
        previewMatchesDesign(
          design,
          headerMotionFingerprint(headerMotionProfile(template)),
        ),
      ),
    )
    .replace('EDITOR_FIELDS', () => JSON.stringify(packed))
    .replace('EDITOR_ARTWORK', () =>
      JSON.stringify({ refs: outlines, shield: shieldDefinition(source) }),
    )
    .replace('EDITOR_CLIENT', () => client)
    .replace('HEADER_SHEET', () => sheet)
}

if (isMainModule(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      output: { type: 'string' },
      'help-output': { type: 'string' },
      serve: { type: 'boolean' },
    },
  })
  const file = path.resolve(
    values.output ??
      fileURLToPath(
        new URL(
          '../../../build/designer/header.generated.html',
          import.meta.url,
        ),
      ),
  )
  const help = path.resolve(
    values['help-output'] ??
      fileURLToPath(
        new URL(
          '../../../build/preview/command/help.generated.html',
          import.meta.url,
        ),
      ),
  )
  const directory = path.dirname(help)
  const login = reportPage(directory, 'login')
  const setup = reportPage(directory, 'scan setup')
  async function writePage(target: string, build: () => Promise<string>) {
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, await build())
  }
  await Promise.all([
    writePage(file, buildLogoEditor),
    writePage(help, buildStandaloneHelp),
    writePage(login.file, buildLoginPreview),
    writePage(setup.file, buildScanSetupPreview),
  ])
  const reports = [login, setup]
  if (isBuiltin('node:ffi')) {
    const { buildReportPreviews } = await import('./report-preview.mjs')
    const previews = await buildReportPreviews()
    for (const { html, name } of previews) {
      const page = reportPage(directory, name)
      // eslint-disable-next-line no-await-in-loop -- Publish the link only when the file exists.
      await writePage(page.file, async () => html)
      reports.push(page)
    }
  } else {
    console.warn(
      'Use Node 26 to include Analytics, Audit log and Threat feed previews.',
    )
  }
  console.log(file, help, ...reports.map(page => page.file))
  if (values.serve) {
    const server = createEditorServer(file, help, reports)
    server.listen(Number(process.env['PORT'] ?? 0), '127.0.0.1', () => {
      const address = server.address()
      if (address && typeof address !== 'string') {
        const origin =
          process.env['PORTLESS_URL'] ?? `http://127.0.0.1:${address.port}`
        console.log(`${origin}/designer/header.html`)
      }
    })
  }
}
