import childProcess from 'node:child_process'
import dgram from 'node:dgram'
import http from 'node:http'
import http2 from 'node:http2'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { fileURLToPath } from 'node:url'
import { workerData } from 'node:worker_threads'

import { parseCdxgenNpmRequest, writeCdxgenNpmBom } from './cdxgen-npm-bom.mts'

import type { CreateNodejsBom } from './cdxgen-npm-bom.mts'

const request = parseCdxgenNpmRequest(workerData?.socketIpc)

// cdxgen probes host tools while importing its API. A nonempty allowlist
// prevents those probes from spawning commands; the restricted npm API path
// does not need any subprocesses.
process.env['CDXGEN_PLUGINS_DIR'] = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'plugins-empty',
)
process.env['CDXGEN_ALLOWED_COMMANDS'] = 'socket-sea-no-commands-allowed'

const denied = () => {
  throw new Error(
    'Standalone cdxgen cannot start subprocesses or access the network',
  )
}
Object.assign(childProcess, {
  spawn: denied,
  spawnSync: denied,
  exec: denied,
  execSync: denied,
  execFile: denied,
  execFileSync: denied,
  fork: denied,
})
for (const module of [http, https]) {
  module.request = denied
  module.get = denied
}
net.connect = denied
net.createConnection = denied
net.Socket.prototype.connect = denied
http2.connect = denied
dgram.createSocket = denied
tls.connect = denied
tls.TLSSocket.prototype.connect = denied
globalThis.fetch = denied
syncBuiltinESMExports()

// Rolldown stages the API alongside this worker. Load it after setting up the worker.
await writeCdxgenNpmBom(request, async () => {
  const cdxgenEntrypoint = './lib/cli/index.js'
  const { createNodejsBom } = (await import(cdxgenEntrypoint)) as {
    createNodejsBom: CreateNodejsBom
  }
  return createNodejsBom
})
