/** Run the save dialog in the Node preview's child process. */
import { runSaveDialog } from './index.mts'

process.stdout.write(runSaveDialog(process.argv[2]) ?? '')
