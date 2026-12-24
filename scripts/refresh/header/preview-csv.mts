import {
  reportLabels,
  saveIcon,
} from '../../../src/utils/terminal/report-actions.mts'

export function previewFooter(csv?: string, action = '') {
  const controls =
    csv === undefined
      ? ''
      : `<div id="hint" role="status" hidden></div>
      <a id="download" hidden href="data:text/csv;charset=utf-8,${encodeURIComponent(csv)}"></a>`
  const link =
    csv === undefined
      ? ''
      : `<div class="report-links">${action}<button id="export" type="button" aria-label="Export CSV"><span class="report-export-label">${reportLabels.export}</span> <span aria-hidden="true">${saveIcon}</span></button></div>`
  return `${controls}
      <div class="report-footer">
        <div class="keys"></div>
        ${link}
      </div>`
}
