import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createTerminal } from '@termless/core'
import { createXtermBackend } from '@termless/xtermjs'
import { onTestFinished } from 'vitest'

import { describeTuiSnapshots } from '../lib/termless/tui-snapshots.mts'

describeTuiSnapshots(
  'npm',
  [process.execPath, path.resolve('bin/cli.js')],
  async rows => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'socket-npm-tui-'))
    const terminal = createTerminal({
      backend: createXtermBackend(),
      cols: 120,
      rows,
    })
    onTestFinished(async () => {
      await terminal.close()
      await rm(cwd, { recursive: true, force: true })
    })
    return { cwd, terminal }
  },
)
