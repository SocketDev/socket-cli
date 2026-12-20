import { promises as fs } from 'node:fs'
import path from 'node:path'

import { parse as parseToml } from 'smol-toml'

import { SOCKET_JSON } from '../../constants.mts'
import { InputError, isErrnoException } from '../../utils/errors.mts'
import { isRecord } from '../../utils/objects.mts'
import { getDefaultSocketJson } from '../../utils/socket-json.mts'
import { writeAtomicallyWithoutOverwrite } from '../../utils/write-new-file.mts'

export function convertPythonScanConfig(source: string, filename: string) {
  const extension = path.extname(filename).toLowerCase()
  if (extension !== '.json' && extension !== '.toml') {
    throw new InputError('Use a .toml or .json file with --from-python.')
  }

  let document: unknown
  try {
    document = extension === '.toml' ? parseToml(source) : JSON.parse(source)
  } catch {
    // Parser errors can quote source lines containing credentials.
    throw new InputError(
      `Invalid ${extension.slice(1).toUpperCase()} in ${filename}.`,
    )
  }
  if (!isRecord(document)) {
    throw new InputError(`Expected an object or table at ${filename}.`)
  }
  const scoped = Object.hasOwn(document, 'socketcli')
  const config = scoped ? document['socketcli'] : document
  if (!isRecord(config) || config instanceof Date) {
    throw new InputError(
      `Expected an object or table at ${filename}${scoped ? ':socketcli' : ''}.`,
    )
  }
  const create: { branch?: string; repo?: string; workspace?: string } = {}
  const ci: {
    reach?: boolean
    strictBlocking?: boolean
    subPath?: string[]
    workspaceName?: string
  } = {}
  const keys = Object.keys(config).sort()
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    const field = `${filename}:${scoped ? 'socketcli.' : ''}${key}`
    const value = config[key]
    if (key === 'reach' || key === 'strict_blocking') {
      if (typeof value !== 'boolean') {
        throw new InputError('Expected true or false at ' + field + '.')
      }
      ci[key === 'reach' ? 'reach' : 'strictBlocking'] = value
      continue
    }
    if (key === 'sub_paths') {
      if (
        !Array.isArray(value) ||
        !value.length ||
        value.some(
          dir =>
            typeof dir !== 'string' ||
            !dir.trim() ||
            path.win32.isAbsolute(dir) ||
            dir.split(/[\\/]/u).includes('..'),
        )
      ) {
        throw new InputError(
          'Expected a list of relative folders at ' + field + '.',
        )
      }
      ci.subPath = value
      continue
    }
    if (key === 'workspace_name') {
      if (typeof value !== 'string' || !value.trim() || /[\\/]/u.test(value)) {
        throw new InputError(
          'Expected a name without slashes at ' + field + '.',
        )
      }
      ci.workspaceName = value.trim()
      continue
    }
    if (key !== 'branch' && key !== 'repo' && key !== 'workspace') {
      const hint =
        key.replaceAll('-', '_') === 'api_token'
          ? 'Set SOCKET_CLI_API_TOKEN in your environment.'
          : 'Remove this key from the file you import. See socket scan create --help for scan flags.'
      throw new InputError(`${field} has no socket.json scan default. ${hint}`)
    }
    if (typeof value !== 'string' || !value.trim()) {
      throw new InputError(`Expected a nonempty string at ${field}.`)
    }
    if (key === 'repo' && value.includes('/')) {
      throw new InputError(
        `Use the repo name without its owner at ${field}. For team/shop, use shop.`,
      )
    }
    create[key] = value
  }
  if (Boolean(ci.subPath) !== Boolean(ci.workspaceName)) {
    throw new InputError('Set sub_paths and workspace_name together.')
  }
  return {
    ...getDefaultSocketJson(),
    defaults: { scan: { create }, ...(Object.keys(ci).length && { ci }) },
  }
}

export async function migratePythonScanConfig(
  filename: string,
  cwd: string,
  dryRun = false,
  preview?: (settings: string) => void,
) {
  let bytes: Buffer
  try {
    bytes = await fs.readFile(filename)
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      throw new InputError(
        `Config file not found: ${filename}. Check the path passed to --from-python.`,
      )
    }
    throw error
  }
  let source: string
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new InputError(`Expected UTF-8 text in ${filename}.`)
  }
  const config = convertPythonScanConfig(source, filename)
  const destination = path.join(cwd, SOCKET_JSON)
  if (dryRun) {
    preview?.(JSON.stringify(config.defaults, null, 2))
    return destination
  }
  try {
    await writeAtomicallyWithoutOverwrite(destination, temporary =>
      fs.writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, {
        flag: 'wx',
        mode: 0o600,
      }),
    )
  } catch (error) {
    if (isErrnoException(error) && error.code === 'EEXIST') {
      throw new InputError(
        `${destination} already exists. Import into an empty folder, then copy the settings you need.`,
      )
    }
    throw error
  }
  return destination
}
