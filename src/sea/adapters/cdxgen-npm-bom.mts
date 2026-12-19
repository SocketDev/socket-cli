import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import util from 'node:util'

import { validateCdxgenNpmProject } from './cdxgen-npm-project.mts'
import { isRecord } from '../../utils/objects.mts'

export type CreateNodejsBom = (
  root: string,
  options: Record<string, unknown>,
) => Promise<{ bomJson?: unknown } | undefined>

export async function createCdxgenNpmBom(
  createNodejsBom: CreateNodejsBom,
  isolatedRoot: string,
  originalRoot: string,
): Promise<string> {
  let incompleteNotice = ''
  const originalConsole = new Map<
    'log' | 'warn' | 'error',
    typeof console.log
  >()
  for (const method of ['log', 'warn', 'error'] as const) {
    const original = console[method]
    originalConsole.set(method, original)
    console[method] = (...args: unknown[]) => {
      const message = util.format(...args)
      if (
        message.includes('Unable to parse') &&
        message.includes('The resulting SBOM would be incomplete.')
      ) {
        incompleteNotice += message
      }
      original.apply(console, args)
    }
  }
  let bom
  try {
    bom = await createNodejsBom(isolatedRoot, {
      projectType: ['npm'],
      installDeps: false,
      noBabel: true,
      recurse: false,
      deep: false,
      evidence: false,
      includeCrypto: false,
      includeFormulation: false,
      lifecycle: 'pre-build',
      specVersion: 1.6,
      output: undefined,
    })
  } finally {
    for (const [method, original] of originalConsole) {
      console[method] = original
    }
  }
  if (incompleteNotice) {
    throw new Error(
      'cdxgen could not parse the package-lock; refusing an incomplete SBOM',
    )
  }
  if (!bom?.bomJson) {
    throw new Error('cdxgen did not produce an npm BOM')
  }

  const rewriteTemporaryPath = (sourceValue: string) => {
    const sourcePath = path.resolve(
      path.isAbsolute(sourceValue)
        ? sourceValue
        : path.join(isolatedRoot, sourceValue),
    )
    if (
      sourcePath === isolatedRoot ||
      sourcePath.startsWith(`${isolatedRoot}${path.sep}`)
    ) {
      return path.join(originalRoot, path.relative(isolatedRoot, sourcePath))
    }
    return sourceValue
  }
  const rewriteSourcePaths = (value: unknown, inEvidence = false): void => {
    if (!value || typeof value !== 'object') {
      return
    }
    if (Array.isArray(value)) {
      for (const child of value) {
        rewriteSourcePaths(child, inEvidence)
      }
      return
    }
    if (!isRecord(value)) {
      return
    }
    if (value['name'] === 'SrcFile' && typeof value['value'] === 'string') {
      value['value'] = rewriteTemporaryPath(value['value'])
    } else if (
      value['name'] === 'cdx:npm:binPaths' &&
      typeof value['value'] === 'string'
    ) {
      value['value'] = value['value']
        .split(', ')
        .map(rewriteTemporaryPath)
        .join(', ')
    }
    const evidence = inEvidence || Object.hasOwn(value, 'identity')
    for (const [key, child] of Object.entries(value)) {
      if (
        evidence &&
        ['value', 'concludedValue', 'location'].includes(key) &&
        typeof child === 'string'
      ) {
        value[key] = rewriteTemporaryPath(child)
      } else {
        rewriteSourcePaths(child, evidence || key === 'evidence')
      }
    }
  }
  rewriteSourcePaths(bom.bomJson)
  return `${JSON.stringify(bom.bomJson, null, 2)}\n`
}

export function parseCdxgenNpmRequest(request: unknown) {
  if (!isRecord(request)) {
    throw new Error('Invalid Socket cdxgen Worker request')
  }
  const { outputPath, projectPath, sourceRoot } = request
  if (
    typeof projectPath !== 'string' ||
    typeof sourceRoot !== 'string' ||
    typeof outputPath !== 'string'
  ) {
    throw new Error('Invalid Socket cdxgen Worker request')
  }
  return { outputPath, projectPath, sourceRoot }
}

export async function writeCdxgenNpmBom(
  request: ReturnType<typeof parseCdxgenNpmRequest>,
  loadCreateNodejsBom: () => Promise<CreateNodejsBom>,
): Promise<void> {
  const { outputPath, projectPath, sourceRoot } = request
  const isolatedRoot = path.resolve(projectPath)
  const originalRoot = path.resolve(sourceRoot)
  const packageJson: unknown = JSON.parse(
    await readFile(path.join(isolatedRoot, 'package.json'), 'utf8'),
  )
  const packageLock: unknown = JSON.parse(
    await readFile(path.join(isolatedRoot, 'package-lock.json'), 'utf8'),
  )
  validateCdxgenNpmProject(packageJson, packageLock)
  const createNodejsBom = await loadCreateNodejsBom()
  const serialized = await createCdxgenNpmBom(
    createNodejsBom,
    isolatedRoot,
    originalRoot,
  )
  if (outputPath === '-') {
    process.stdout.write(serialized)
  } else {
    await writeFile(outputPath, serialized, { encoding: 'utf8' })
  }
}
