// Run the same sample through the real OpenTUI screen without scanning a folder.
import {
  imageCommand,
  sampleImageSession,
  sampleImageSource,
  sampleTable,
} from './image-preview.mts'
import { imageThumbnail } from '../../../src/commands/optimize/images/preview.mts'
import { saveImageCsv } from '../../../src/commands/optimize/images/report.mts'
import { showImageReport } from '../../../src/sea/opentui.mts'

const session = sampleImageSession()
await showImageReport(
  sampleTable,
  file => saveImageCsv(session.rows, file),
  async file => imageThumbnail(await sampleImageSource(file)),
  session.update,
  imageCommand + ' (mockup)',
)
