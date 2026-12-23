import { fileURLToPath, pathToFileURL } from 'node:url'

import standaloneCode from 'ajv/dist/standalone/index.js'

const modules = new Set(
  [
    'commands/scan/validate-reach-facts.mts',
    'utils/socket-yml/v1.mts',
    'utils/socket-yml/v2.mts',
  ].map(file => fileURLToPath(new URL(`../../src/${file}`, import.meta.url))),
)

// Both builds ship just the generated functions. Source tests use the same
// schemas and options directly.
export const validators = {
  name: 'socket-validators',
  async load(id) {
    if (!modules.has(id)) {
      return null
    }
    const { ajv, default: validate } = await import(pathToFileURL(id).href)
    return standaloneCode(ajv, validate)
  },
}
