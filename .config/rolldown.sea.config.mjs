/**
 * Rolldown configuration for building SEA bootstrap thin wrapper.
 * Compiles TypeScript bootstrap to CommonJS for Node.js SEA compatibility.
 */

import path from 'node:path'
import url from 'node:url'

const __dirname = path.dirname(url.fileURLToPath(import.meta.url))
const rootDir = path.join(__dirname, '..')

export default {
  input:
    process.env.SEA_BOOTSTRAP || path.join(rootDir, 'src/sea/bootstrap.mts'),
  output: {
    file:
      process.env.SEA_OUTPUT || path.join(rootDir, 'dist/sea/bootstrap.cjs'),
    format: 'cjs',
    codeSplitting: false,
  },
  // The bootstrap loads the CLI from the mounted archive.
  external: ['./dist/cli.js'],
  platform: 'node',
  experimental: { attachDebugInfo: 'none' },
  transform: {
    target: 'node24',
    define: {
      INLINED_SEA_SMOKE_TEST: JSON.stringify(
        JSON.parse(process.env.SEA_SMOKE_TEST || 'null'),
      ),
    },
  },
}
