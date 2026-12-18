import { readFile } from 'node:fs/promises'

import { testRender } from '@opentui/solid'

import {
  bundleHeaderClient,
  commandTemplate,
  escapeText,
  terminalShell,
} from './help-preview.mts'
import { analyticsSections } from '../../../src/commands/analytics/output-analytics.mts'
import { auditLogTable } from '../../../src/commands/audit-log/output-audit-log.mts'
import { threatFeedTable } from '../../../src/commands/threat-feed/output-threat-feed.mts'
import {
  mountAnalyticsDashboard,
  mountNativeTable,
} from '../../../src/sea/opentui.mts'
import { helpPalette } from '../../../src/utils/terminal/help/palette.mts'

// Only sample data. No API calls, local project data or credentials.
const date = day => '2025-06-' + String(day).padStart(2, '0')
const audits = [
  'repo.create',
  'user.invite',
  'scan.create',
  'token.create',
  'repo.update',
].map((type, index) => ({
  event_id: String(10432 - index),
  created_at: date(20 - index) + 'T12:00:00Z',
  type,
  user_email: (index % 2 ? 'sam' : 'lee') + '@example.org',
  ip_address: '192.0.2.' + (10 + index),
  user_agent: index % 2 ? 'Chrome' : 'Socket CLI',
  payload: { repo: 'sample-app' },
}))
const threats = [
  [
    'npm',
    'demo-alpha',
    '1.2.0',
    'Malware',
    'This example reads keys during install.',
  ],
  [
    'pypi',
    'demo-beta',
    '0.4.2',
    'Typosquat',
    'This example uses a name close to a popular package.',
  ],
  [
    'npm',
    'demo-gamma',
    '2.1.5',
    'Malware',
    'This example sends local files to a remote host.',
  ],
  [
    'gem',
    'demo-delta',
    '1.0.3',
    'Malware',
    'This example runs a script when installed.',
  ],
  [
    'pypi',
    'demo-epsilon',
    '0.6.0',
    'Typosquat',
    'This example swaps two letters in a package name.',
  ],
].map(([ecosystem, name, version, threatType, description], index) => ({
  purl: `pkg:${ecosystem}/${name}@${version}`,
  createdAt: date(20 - index),
  locationHtmlUrl: 'https://example.org/' + (index + 1),
  description,
  threatType,
}))
const series = values =>
  Object.fromEntries(values.map((value, index) => [date(1 + index), value]))
const sections = analyticsSections({
  total_critical_alerts: series([6, 5, 7, 6, 9, 3, 2, 5, 4, 2, 1, 2]),
  total_high_alerts: series([18, 21, 20, 24, 18, 16, 14, 17, 18, 12, 14, 11]),
  total_critical_added: series([0, 1, 0, 2, 1, 1, 0, 0, 1, 0, 0, 0]),
  total_high_added: series([3, 2, 4, 3, 5, 1, 2, 0, 3, 2, 0, 1]),
  total_critical_prevented: series([1, 2, 1, 4, 3, 1, 0, 2, 1, 1, 2, 1]),
  total_high_prevented: series([4, 2, 6, 4, 8, 3, 2, 1, 3, 2, 3, 4]),
  total_medium_prevented: series([4, 5, 10, 4, 7, 3, 2, 5, 3, 1, 7, 3]),
  total_low_prevented: series([1, 3, 4, 7, 6, 8, 2, 5, 3, 1, 7, 3]),
})
const alerts = { vuln: 28, malware: 13, 'Install scripts': 8, Typosquats: 4 }

// Keep the actual OpenTUI text, cell widths and colors, including Braille plots.
// Resolve the native colors through the same CSS variables as Help. A
// theme switch can repaint the current frame without duplicating its rows.
const tokens = new Map([
  [helpPalette.dark.accent, 'var(--console-accent)'],
  [helpPalette.dark.fill, 'var(--console-selection)'],
  [helpPalette.dark.shortcut, 'var(--console-shortcut)'],
])
function color(rgba) {
  const hex = '#' + Buffer.from(rgba.toInts()).toString('hex')
  return hex.endsWith('ff') ? (tokens.get(hex.slice(0, 7)) ?? hex) : hex
}

function frameHtml(frame, rows, selected) {
  // The live legend stays below the scrolling content.
  return frame.lines
    .slice(0, -1)
    .map(({ spans }, line) => {
      const cells = spans
        .map(
          span =>
            `<span style="width:${span.width}ch;color:${color(span.fg)};background:${color(span.bg)}">${escapeText(span.text).replace(/[\u2800-\u28ff●]/gu, '<i>$&</i>')}</span>`,
        )
        .join('')
      const index = line - 2 // The command and column headings come first.
      return index >= 0 && index < rows
        ? `<span class="report-row" data-row="${index}" aria-selected="${index === selected}" role="option">${cells}</span>`
        : cells
    })
    .join('\n')
}

export async function captureReport(name) {
  const command = 'socket ' + name
  const table =
    name === 'audit-log'
      ? auditLogTable('demo', audits)
      : name === 'threat-feed'
        ? threatFeedTable(threats)
        : undefined
  let legend
  const screen = await testRender(
    () => {
      const panel = table
        ? mountNativeTable(...table, command, () => {})
        : mountAnalyticsDashboard(sections, alerts, command)
      // Let the same HTML fieldset as Help draw the frame and title.
      legend = panel.title.trim()
      panel.border = false
      panel.paddingX = 0
      panel.paddingTop = 0
      return panel
    },
    { width: 110, height: table ? 24 : 55 },
  )
  const frames = []
  const capture = async key => {
    if (key) {
      screen.mockInput.pressKey(key)
    }
    await screen.flush()
    frames.push(
      frameHtml(screen.captureSpans(), table?.[2].length ?? 0, frames.length),
    )
  }
  try {
    await capture()
    if (table) {
      for (let i = 1; i < table[2].length; i++) {
        // eslint-disable-next-line no-await-in-loop -- Capture each successive selection.
        await capture('ARROW_DOWN')
      }
    } else {
      await capture('a')
      await capture('+')
      await capture('a')
    }
    return { command, frames, legend, details: table?.[3] }
  } finally {
    await screen.dispose()
  }
}

export async function buildReportPreviews() {
  const [css, client] = await Promise.all([
    readFile(new URL('report-frame.css', import.meta.url), 'utf8'),
    bundleHeaderClient('report-frame.mjs'),
  ])
  const pages = []
  for (const name of ['analytics', 'audit-log', 'threat-feed']) {
    // eslint-disable-next-line no-await-in-loop -- One native renderer owns the terminal at a time.
    const report = await captureReport(name)
    const { command, details, frames, legend: title } = report
    // eslint-disable-next-line no-await-in-loop -- Build one standalone page per report.
    const shell = await terminalShell(await commandTemplate(title))
    const markup = `<div class="shell">
      <fieldset id="view" data-report="${name}">
        <legend>${escapeText(title)}</legend>
        <div class="report-content" tabindex="0" aria-label="${title} sample">
          ${frames.map((frame, index) => `<pre${details ? ' role="listbox"' : ''} data-detail="${escapeText(details?.(index) ?? '')}"${index ? ' hidden' : ''}>${frame}</pre>`).join('')}
        </div>
        <div class="keys"></div>
      </fieldset>
      <pre id="selection" hidden></pre>
      <button id="again" hidden>$ ${command} ↵</button>
    </div>`
    const html = shell
      .replace('</style>', () => css + '</style>')
      .replace('HELP_PREVIEW', () => markup)
      .replace('HELP_BEHAVIOR', () => client)
      .replace('HEADER_SHEET', '')
    pages.push({ name, title, html })
  }
  return pages
}
