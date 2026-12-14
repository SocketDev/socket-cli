import fs from 'node:fs'

import { REQUIREMENTS_TXT } from '../../constants.mts'
import { failMsgWithBadge } from '../../utils/fail-msg-with-badge.mts'
import { logger } from '../../utils/logger.mts'
import { serializeResultJson } from '../../utils/serialize-result-json.mts'

import type { CResult, OutputKind } from '../../types.mts'

function writeRequirements(
  out: string,
  contents: string,
  requireSingleLink: boolean,
): void {
  const stat = fs.lstatSync(out, { bigint: true, throwIfNoEntry: false })
  if (!stat) {
    fs.writeFileSync(out, contents, { flag: 'wx' })
    return
  }
  if (!stat.isFile()) {
    throw new Error(`Expected a regular output file at ${out}`)
  }

  // Open without truncating. On platforms without O_NOFOLLOW, verify the
  // opened file still matches the regular file we inspected before writing.
  const { O_NOFOLLOW, O_NONBLOCK, O_WRONLY } = fs.constants
  const fd = fs.openSync(out, O_WRONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0))
  try {
    const opened = fs.fstatSync(fd, { bigint: true })
    if (
      opened.dev !== stat.dev ||
      opened.ino !== stat.ino ||
      !opened.isFile() ||
      (requireSingleLink && opened.nlink !== 1n)
    ) {
      throw new Error(`Output file changed while opening ${out}`)
    }
    fs.ftruncateSync(fd)
    fs.writeFileSync(fd, contents, 'utf8')
  } finally {
    fs.closeSync(fd)
  }
}

export async function outputRequirements(
  result: CResult<{ content: string; pip: string }>,
  outputKind: OutputKind,
  out: string,
  requireSingleLink = false,
) {
  if (!result.ok) {
    process.exitCode = result.code ?? 1
    if (outputKind === 'json') {
      logger.log(serializeResultJson(result))
      return
    }
    logger.fail(failMsgWithBadge(result.message, result.cause))
    return
  }

  if (outputKind === 'json') {
    const json = serializeResultJson(result)

    if (out === '-') {
      logger.log(json)
    } else {
      writeRequirements(out, json, requireSingleLink)
    }

    return
  }

  if (outputKind === 'markdown') {
    const arr = []
    arr.push('# Converted Conda file')
    arr.push('')
    arr.push(
      `This is the Conda \`environment.yml\` file converted to python \`${REQUIREMENTS_TXT}\`:`,
    )
    arr.push('')
    arr.push(`\`\`\`file=${REQUIREMENTS_TXT}`)
    arr.push(result.data.pip)
    arr.push('```')
    arr.push('')
    const md = arr.join('\n')

    if (out === '-') {
      logger.log(md)
    } else {
      writeRequirements(out, md, requireSingleLink)
    }
    return
  }

  if (out === '-') {
    logger.log(result.data.pip)
    logger.log('')
  } else {
    writeRequirements(out, result.data.pip, requireSingleLink)
  }
}
