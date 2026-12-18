import { reportLabels } from '../../../src/utils/terminal/report-actions.mts'

export function previewCsvMarkup(csv: string) {
  return `<input id="destination" aria-label="Save CSV" autocomplete="off" spellcheck="false" maxlength="4096" hidden>
      <div id="hint" role="status" hidden></div>
      <div class="report-footer">
        <div class="keys"></div>
        <button id="export" type="button" aria-label="Export CSV">${reportLabels.export}</button>
      </div>
      <a id="download" hidden href="data:text/csv;charset=utf-8,${encodeURIComponent(csv)}"></a>`
}
