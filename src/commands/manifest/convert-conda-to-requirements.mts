import { readFileSync } from 'node:fs'
import path from 'node:path'

import { parsePipRequirementsLine } from 'pip-requirements-js'
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'

import { errorMessage } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import { stripAnsi } from '../../utils/strings.mts'

import type { CResult } from '../../types.mts'

function prepareContent(content: string): string {
  return stripAnsi(content.trim())
}

export async function convertCondaToRequirements(
  filename: string,
  cwd: string,
  verbose: boolean,
): Promise<CResult<{ content: string; pip: string }>> {
  let content: string
  if (filename === '-') {
    if (verbose) {
      logger.info(`[VERBOSE] reading input from stdin`)
    }

    const strings: string[] = []
    content = await new Promise((resolve, reject) => {
      process.stdin.on('data', chunk => {
        const input = chunk.toString()
        strings.push(input)
      })
      process.stdin.on('end', () => {
        resolve(prepareContent(strings.join('')))
      })
      process.stdin.on('error', e => {
        if (verbose) {
          logger.error('Unexpected error while reading from stdin:', e)
        }
        reject(e)
      })
      process.stdin.on('close', () => {
        if (strings.length) {
          if (verbose) {
            logger.error(
              'warning: stdin closed explicitly with some data received',
            )
          }
          resolve(prepareContent(strings.join('')))
        } else {
          if (verbose) {
            logger.error('stdin closed explicitly without data received')
          }
          reject(new Error('No data received from stdin'))
        }
      })
    })

    if (!content) {
      return {
        ok: false,
        message: 'Manifest Generation Failed',
        cause: 'No data received from stdin',
      }
    }
  } else {
    const filepath = path.resolve(cwd, filename)

    if (verbose) {
      logger.info(`[VERBOSE] target: ${filepath}`)
    }

    try {
      content = readFileSync(filepath, 'utf8')
    } catch (error) {
      return {
        ok: false,
        message: 'Manifest Generation Failed',
        cause:
          (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? `The file was not found at ${filepath}`
            : errorMessage(error),
      }
    }

    if (!content) {
      return {
        ok: false,
        message: 'Manifest Generation Failed',
        cause: `File at ${filepath} is empty`,
      }
    }
  }

  try {
    return {
      ok: true,
      data: {
        content,
        pip: convertCondaToRequirementsFromInput(
          content,
          process.env?.['SOCKET_CLI_ALLOW_PIP_OPTIONS'] === '1',
        ),
      },
    }
  } catch (error) {
    return {
      ok: false,
      message: 'Manifest Generation Failed',
      cause: errorMessage(error),
    }
  }
}

function isPipRequirement(line: string, allowPipOptions: boolean): boolean {
  if (
    !line ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(line.replaceAll('\t', '')) ||
    line.endsWith('\\')
  ) {
    return false
  }

  // pip also accepts local projects, archives and unnamed VCS references.
  const editable = /^(?:-e\s+|--editable(?:\s+|=))/u
  let requirement = line.split(/\s+#/u, 1)[0]!
  if (requirement.startsWith('-') && !editable.test(requirement)) {
    if (!allowPipOptions) {
      return false
    }
    const indexOption = requirement.replace(/^-i\s*/u, '--index-url=')
    const index = /^--(?:extra-)?index-url(?:=|\s+)(https?:\/\/\S+)$/iu.exec(
      indexOption,
    )
    if (index) {
      return URL.canParse(index[1]!)
    }
    return (
      requirement === '--no-index' ||
      /^(?:-[rc]\s*|--(?:requirement|constraint)(?:=|\s+))[^\s-]\S*$/u.test(
        requirement,
      )
    )
  }
  if (allowPipOptions) {
    // Hashes are per-requirement options. Keep validating the dependency itself.
    requirement = requirement.replace(
      /(?:\s+--hash(?:=|\s+)(?:sha256:[\da-f]{64}|sha384:[\da-f]{96}|sha512:[\da-f]{128}))+$/iu,
      '',
    )
  }
  const target = requirement.replace(editable, '')
  if (
    /^(?:\.{1,2}(?:[/\\]|$)|[/\\]|[a-z]:[/\\])/iu.test(target) ||
    /^[^\s-][^\s]*\.(?:whl|zip|tar\.gz)$/iu.test(target)
  ) {
    return !/\s/u.test(target)
  }
  if (
    /^(?:(?:git|hg|svn|bzr)\+)?(?:https?|ssh|git|ftp|file|svn|hg|bzr):\/\//iu.test(
      target,
    )
  ) {
    return !/\s/u.test(target) && URL.canParse(target)
  }
  if (editable.test(requirement)) {
    return /^[\w.-]+(?:\[[\w.,-]+\])?$/u.test(target)
  }
  try {
    // The parser treats '==' as a prefix of '===' and rejects trailing commas.
    const normalized = requirement
      .replace(/===/gu, '==')
      .replace(/([<>=!~]=?\s*[\w.*!+-]+),\s*(?=[);]|$)/u, '$1')
    const parsed = parsePipRequirementsLine(normalized, {
      includeLocations: true,
    })
    return (
      !!parsed &&
      parsed.location.endIdx === normalized.length &&
      (parsed.data.type !== 'ProjectURL' || !!parsed.data.url?.data)
    )
  } catch {
    return false
  }
}

export function convertCondaToRequirementsFromInput(
  input: string,
  allowPipOptions = false,
): string {
  const source = stripAnsi(input)
  const doc = parseDocument(source, { schema: 'failsafe' })
  if (doc.errors.length) {
    throw new Error(doc.errors[0]!.message)
  }
  const dependencies = doc.get('dependencies', true)
  if (!isSeq(dependencies)) {
    return ''
  }
  const block = dependencies.items.find(dep => isMap(dep) && dep.has('pip'))
  if (!isMap(block)) {
    return ''
  }
  const pip = block.get('pip', true)
  if (isScalar(pip) && pip.value === '') {
    return ''
  }
  if (!isSeq(pip)) {
    throw new Error(
      'Expected a list of requirements under pip in environment.yml',
    )
  }
  return pip.items
    .map((entry, index) => {
      // Preserve the inline YAML comment, including its leading whitespace.
      const end = isScalar(entry) ? entry.range?.[1] : undefined
      const comment =
        end === undefined
          ? ''
          : (/^[ \t]+#[^\r\n]*/u.exec(source.slice(end))?.[0] ?? '')
      const line =
        isScalar(entry) && typeof entry.value === 'string'
          ? entry.value.trim() + comment
          : ''
      if (!isPipRequirement(line, allowPipOptions)) {
        throw new Error(
          `Invalid pip requirement at entry ${index + 1} in environment.yml`,
        )
      }
      return line
    })
    .join('\n')
}
