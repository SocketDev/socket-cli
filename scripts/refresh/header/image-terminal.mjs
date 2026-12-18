// Run the same sample through the real OpenTUI screen without scanning a folder.
import { imageCommand, sampleImages, sampleTable } from './image-preview.mts'
import { saveImageCsv } from '../../../src/commands/optimize/images/report.mts'
import { showImageReport } from '../../../src/sea/opentui.mts'

await showImageReport(
  sampleTable,
  file => saveImageCsv(sampleImages, file),
  imageCommand,
)
