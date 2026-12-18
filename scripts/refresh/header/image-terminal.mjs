// Run the same sample through the real OpenTUI screen without scanning a folder.
import {
  imageCommand,
  sampleImageSource,
  sampleImages,
  sampleTable,
} from './image-preview.mts'
import { imageThumbnail } from '../../../src/commands/optimize/images/preview.mts'
import { saveImageCsv } from '../../../src/commands/optimize/images/report.mts'
import { showImageReport } from '../../../src/sea/opentui.mts'

await showImageReport(
  sampleTable,
  file => saveImageCsv(sampleImages, file),
  async file => imageThumbnail(await sampleImageSource(file)),
  imageCommand,
)
