import path from 'node:path'
import { workerData } from 'node:worker_threads'

import { convertSynpProject } from './synp-project.mts'

async function main(): Promise<void> {
  const ipc = workerData && workerData.socketIpc
  if (
    !ipc ||
    typeof ipc.projectPath !== 'string' ||
    typeof ipc.outputPath !== 'string' ||
    path.basename(ipc.outputPath) !== 'package-lock.json' ||
    !path
      .basename(path.dirname(ipc.outputPath))
      .startsWith('socket-cdxgen-api-')
  ) {
    throw new Error('Invalid Socket Synp Worker request')
  }

  const projectPath = path.resolve(ipc.projectPath)
  const outputPath = path.resolve(ipc.outputPath)
  await convertSynpProject(projectPath, outputPath)
}

main().catch(error => {
  process.stderr.write(`${error && error.stack ? error.stack : error}\n`)
  process.exitCode = 1
})
