import { readFile } from 'node:fs/promises'

import { TextAttributes } from '@opentui/core'
import { testRender } from '@opentui/solid'

import { bundleHeaderClient, commandView, escapeText } from './help-preview.mts'
import {
  analyticsCsv,
  analyticsSections,
  formatDataOrg,
} from '../../../src/commands/analytics/output-analytics.mts'
import {
  auditLogCsv,
  auditLogTable,
} from '../../../src/commands/audit-log/output-audit-log.mts'
import {
  threatFeedCsv,
  threatFeedTable,
} from '../../../src/commands/threat-feed/output-threat-feed.mts'
import { mountAnalyticsDashboard } from '../../../src/sea/opentui.mts'
import { analyticsPalette } from '../../../src/utils/terminal/analytics-palette.mts'
import { helpPalette } from '../../../src/utils/terminal/help/palette.mts'
import {
  reportPanePercent,
  reportTableLayout,
  reportTableRows,
  reportTableTitle,
} from '../../../src/utils/terminal/report-layout.mts'
import { screenTitles } from '../../../src/utils/terminal/screen-titles.mts'
import { leftClick, testFrames } from '../../test/termless/renderer.mts'

// Only sample data. No API calls, local project data or credentials.
const date = day => '2025-06-' + String(day).padStart(2, '0')
const earlierAuditTypes = [
  'repo.update',
  'scan.create',
  'scan.delete',
  'token.create',
  'token.revoke',
  'user.invite',
]
const audits = [
  'repo.create',
  'user.invite',
  'scan.create',
  'token.create',
  'repo.update',
  ...Array.from(
    { length: 27 },
    (_, index) => earlierAuditTypes[index % earlierAuditTypes.length],
  ),
].map((type, index) => ({
  event_id: String(10432 - index),
  created_at: new Date(Date.UTC(2025, 5, 20 - index, 12))
    .toISOString()
    .replace('.000Z', 'Z'),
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
  [
    'npm',
    'demo-long-url',
    '1.0.0',
    'Malware',
    'This sample has a long URL with a long file name.',
    'https://example.org/npm/package/demo-long-url/overview/1.0.0/files/' +
      'scripts/install/optional-dependencies/platforms/linux/x64/' +
      'this-is-a-long-file-name-for-testing-how-the-threat-details-url-wraps-in-a-narrow-terminal.js',
  ],
  [
    'npm',
    'demo-long-name-for-a-package-that-shows-how-the-threat-feed-wraps-text-' +
      'when-the-full-package-name-and-version-are-wider-than-the-details-pane',
    '2.4.1',
    'Typosquat',
    'This sample has a long package name.',
  ],
].map(([ecosystem, name, version, threatType, description, url], index) => ({
  id: index + 1,
  removedAt: null,
  packageHtmlUrl: 'https://example.org/packages/' + name,
  purl: `pkg:${ecosystem}/${name}@${version}`,
  createdAt: date(20 - index),
  locationHtmlUrl: url ?? 'https://example.org/' + (index + 1),
  description,
  threatType,
}))
const series = values =>
  Object.fromEntries(values.map((value, index) => [date(1 + index), value]))
const analytics = {
  total_critical_alerts: series([6, 5, 7, 6, 9, 3, 2, 5, 4, 2, 1, 2]),
  total_high_alerts: series([18, 21, 20, 24, 18, 16, 14, 17, 18, 12, 14, 11]),
  total_critical_added: series([0, 1, 0, 2, 1, 1, 0, 0, 1, 0, 0, 0]),
  total_high_added: series([3, 2, 4, 3, 5, 1, 2, 0, 3, 2, 0, 1]),
  total_critical_prevented: series([1, 2, 1, 4, 3, 1, 0, 2, 1, 1, 2, 1]),
  total_high_prevented: series([4, 2, 6, 4, 8, 3, 2, 1, 3, 2, 3, 4]),
  total_medium_prevented: series([4, 5, 10, 4, 7, 3, 2, 5, 3, 1, 7, 3]),
  total_low_prevented: series([1, 3, 4, 7, 6, 8, 2, 5, 3, 1, 7, 3]),
  total_medium_alerts: series([26, 24, 22, 20, 18, 16, 14, 13, 12, 11, 10, 9]),
  total_low_alerts: series([32, 30, 30, 28, 24, 21, 20, 18, 15, 10, 10, 9]),
  total_medium_added: series([1, 0, 1, 2, 0, 0, 3, 0, 1, 0, 0, 0]),
  total_low_added: series([2, 1, 0, 3, 1, 0, 0, 0, 1, 0, 0, 1]),
  top_five_alert_types: {
    vuln: 28,
    malware: 13,
    'Install scripts': 8,
    Typosquats: 4,
  },
}
const samples = { org: 'demo', audits, threats, analytics }

// Keep the actual OpenTUI text, cell widths and colors, including Braille plots.
// Resolve native colors through CSS variables so either theme can repaint a captured frame.
const tokens = new Map([
  [helpPalette.dark.accent, 'var(--console-accent)'],
  [helpPalette.dark.fill, 'var(--console-selection)'],
  [helpPalette.dark.shortcut, 'var(--console-shortcut)'],
  ...Object.entries(analyticsPalette.dark).map(([role, color]) => [
    color,
    `var(--analytics-${role})`,
  ]),
])
const analyticsStyles = Object.entries(analyticsPalette)
  .map(([mode, palette]) => {
    const properties = Object.entries(palette)
      .map(([role, color]) => `--analytics-${role}:${color};`)
      .join('')
    return `:root[data-theme="${mode}"]{${properties}}`
  })
  .join('')
function color(rgba) {
  const hex = '#' + Buffer.from(rgba.toInts()).toString('hex')
  return hex.endsWith('ff') ? (tokens.get(hex.slice(0, 7)) ?? hex) : hex
}

function frameHtml({ lines }) {
  const end = lines.findLastIndex(line =>
    line.spans.some(span => span.text.trim()),
  )
  return lines
    .slice(0, end + 1)
    .map(({ spans }) =>
      spans
        .map(span => {
          const text = escapeText(span.text)
          const html = /^[▶▼] /u.test(text)
            ? `<button type="button" data-alerts aria-expanded="${text.startsWith('▼')}">${text.trimEnd()}</button>`
            : text
                .replace(/[\u2800-\u28ff●]/gu, '<i>$&</i>')
                .replace(
                  /━+/gu,
                  bar =>
                    `<span data-bar style="width:${bar.length}ch">${bar}</span>`,
                )
          const weight =
            span.attributes & TextAttributes.BOLD ? ';font-weight:bold' : ''
          return `<span style="width:${span.width}ch;color:${color(span.fg)};background:${color(span.bg)}${weight}">${html}</span>`
        })
        .join(''),
    )
    .join('\n')
}

async function captureAnalytics(width, height, sections, alertTypes) {
  const screen = await testRender(
    () => {
      const root = mountAnalyticsDashboard(sections, alertTypes, '')
      const [panel] = root.getChildren()
      // Only capture the charts. The browser draws the shared footer.
      panel.getChildren().at(-1).visible = false
      panel.border = false
      panel.paddingX = 0
      panel.paddingY = 0
      return root
    },
    { width, height, ...testFrames },
  )
  try {
    const frames = []
    for (const action of ['start', 'toggle', 'zoom', 'toggle']) {
      if (action === 'toggle') {
        // eslint-disable-next-line no-await-in-loop -- Click the first cell of the native heading.
        await screen.mockMouse.click(0, 0, ...leftClick)
      } else if (action === 'zoom') {
        screen.mockInput.pressKey('+')
      }
      // eslint-disable-next-line no-await-in-loop -- Capture each successive chart state.
      await screen.flush()
      frames.push(frameHtml(screen.captureSpans()))
    }
    return frames
  } finally {
    await screen.dispose()
  }
}

function renderCells(values) {
  return values.map(value => `<span>${escapeText(value)}</span>`).join('')
}

function tablePreview([title, data, details, dateAt]) {
  const layout = reportTableLayout[title]
  const rows = reportTableRows(title, data).map(
    (row, index) =>
      `<div class="report-row report-grid" id="report-row-${index}" role="option" aria-selected="${index === 0}" data-timestamp="${escapeText(dateAt(index))}" data-detail="${escapeText(details(index))}">${renderCells(row)}</div>`,
  )
  return `<div class="report-body">
      <section class="report-table" aria-label="${layout.label}">
        <div class="report-content terminal-scroll">
          <div class="report-grid report-columns">${layout.headers.map((label, index) => `<div class="report-column"${index === layout.headers.length - 1 ? ' data-date' : ''}><button type="button" class="report-sort">${escapeText(label)}</button><button type="button" class="report-resize" aria-description="Use Left and Right to resize. Press Enter to fit." aria-keyshortcuts="ArrowLeft ArrowRight Enter" aria-label="Resize ${escapeText(label)} column"></button></div>`).join('')}</div>
          <div class="report-options" role="listbox" tabindex="0" aria-label="${layout.label}" aria-activedescendant="report-row-0">${rows.join('')}</div>
        </div>
      </section>
      <div class="preview-divider" role="separator" tabindex="0" aria-label="Resize ${layout.label.toLowerCase()} and details" aria-orientation="vertical" aria-controls="report-detail" aria-valuemin="32" aria-valuemax="76" aria-valuenow="${100 - reportPanePercent}"></div>
      <section class="report-details" aria-label="${layout.details}">
        <div class="report-heading">${layout.details}</div>
        <pre id="report-detail" class="terminal-scroll" tabindex="-1"></pre>
      </section>
    </div>`
}

async function analyticsPreview(data, wide) {
  const sections = analyticsSections(data)
  const frames = []
  // A single renderer owns the terminal at a time. Capture both layouts.
  for (const [name, width, height] of [
    ['wide', ...wide],
    ['medium', 72, 91],
    ['narrow', 42, 103],
  ]) {
    // eslint-disable-next-line no-await-in-loop -- Keep native rendering sequential.
    const layout = await captureAnalytics(
      width,
      height,
      sections,
      data.top_five_alert_types,
    )
    frames.push(
      ...layout.map(
        (frame, index) =>
          `<pre data-layout="${name}" data-frame="${index}" style="--frame-columns:${width}"${index ? ' hidden' : ''}>${frame}</pre>`,
      ),
    )
  }
  return `<div class="report-content analytics-content terminal-scroll" tabindex="0" role="region" aria-label="Charts">${frames.join('')}</div>`
}

// The npm dashboards run in Blessed. Use the real terminal captures and
// crop off their window bar since the preview already draws one.
async function npmDashboard(name) {
  const file = new URL(
    `../../../test/snapshots/termless/tui.npm.${name}.svg`,
    import.meta.url,
  )
  const svg = await readFile(file, 'utf8')
  const frame = svg.replace(
    /height="(\d+)" viewBox="0 0 (\d+) \d+"/u,
    (_, height, width) =>
      `height="${height - 40}" viewBox="0 40 ${width} ${height - 40}"`,
  )
  return `<img alt="socket ${name} in npm v1" src="data:image/svg+xml;base64,${Buffer.from(frame).toString('base64')}">`
}

export async function buildReportPreviews(fixture, wide = [112, 62]) {
  const data = fixture ?? samples
  const charts = fixture
    ? formatDataOrg(data.analytics, value =>
        new Date(value).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          timeZone: 'UTC',
        }),
      )
    : analytics
  const exportData = fixture
    ? formatDataOrg(data.analytics, value => value.slice(0, 10))
    : analytics
  const reports = ['analytics', 'audit-log', 'threat-feed']
  const [css, client, dashboards, chart] = await Promise.all([
    readFile(new URL('report-frame.css', import.meta.url), 'utf8'),
    bundleHeaderClient('report-frame.mjs'),
    Promise.all(reports.map(npmDashboard)),
    analyticsPreview(charts, wide),
  ])
  return await Promise.all(
    reports.map(async (name, index) => {
      const command = 'socket ' + name
      const table =
        name === 'audit-log'
          ? auditLogTable(data.org, data.audits)
          : name === 'threat-feed'
            ? threatFeedTable(data.threats)
            : undefined
      const title = table?.[0] ?? screenTitles.analytics
      const csv =
        name === 'analytics'
          ? analyticsCsv(exportData)
          : name === 'audit-log'
            ? auditLogCsv(data.org, data.audits)
            : threatFeedCsv(data.threats)
      const content = table ? tablePreview(table) : chart
      const html = await commandView({
        body: content,
        npmOutput: dashboards[index],
        csv,
        client,
        command,
        css: css + (name === 'analytics' ? analyticsStyles : ''),
        label: table ? reportTableTitle(table[0], table[1].length) : undefined,
        report: name,
        title,
      })
      return { name, title, html }
    }),
  )
}
