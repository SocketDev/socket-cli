import { REDACTED } from '../../../src/constants/redaction.mts'

import type { TerminalBackend } from '@termless/core'

export interface LiteralReplacement {
  readonly search: string
  readonly replacement: string
}

export function cliVersionRedactions(
  version: string | undefined,
): LiteralReplacement[] {
  return version
    ? [
        {
          search: `CLI: v${version}`,
          replacement: `CLI: ${REDACTED}`,
        },
        { search: version, replacement: REDACTED },
      ]
    : []
}

/** Replace known fixture paths before terminal layout, including split PTY chunks. */
export function normalizeBackendPaths(
  backend: TerminalBackend,
  paths: readonly string[],
  replacement = '<NATIVE_FIXTURE>',
): { flush(): void; matched(search: string): boolean } {
  return normalizeBackendOutput(
    backend,
    paths.map(search => ({ search, replacement })),
  )
}

/** Normalize exact known strings before the emulator calculates terminal layout. */
export function normalizeBackendOutput(
  backend: TerminalBackend,
  literals: readonly LiteralReplacement[],
): { flush(): void; matched(search: string): boolean } {
  const replacements = literals
    .filter(({ search }) => search.length > 0)
    .map(
      ({ replacement, search }) =>
        [Buffer.from(search), Buffer.from(replacement)] as const,
    )
    .sort(([a], [b]) => b.length - a.length)
  if (!replacements.length) {
    return { flush() {}, matched: () => false }
  }

  const maxLength = replacements[0]![0].length
  const feed = backend.feed.bind(backend)
  const matches = new Set<string>()
  let pending = Buffer.alloc(0)
  const write = (data: Buffer, flush: boolean) => {
    const combined = Buffer.concat([pending, data])
    const output: Buffer[] = []
    let cursor = 0
    // Kitty PNG uploads can span megabytes of base64. Copy uninterrupted
    // runs in bulk and retain the tail for matches split across writes.
    let nextMatch = 0
    while (cursor < combined.length) {
      if (cursor >= nextMatch && combined.length - cursor > maxLength) {
        nextMatch = combined.length - maxLength + 1
        for (const [needle] of replacements) {
          const found = combined.indexOf(needle, cursor)
          if (found >= 0 && found < nextMatch) {
            nextMatch = found
          }
        }
        if (nextMatch > cursor) {
          output.push(combined.subarray(cursor, nextMatch))
          cursor = nextMatch
        }
      }
      const exact = replacements.find(([needle]) =>
        combined.subarray(cursor, cursor + needle.length).equals(needle),
      )
      if (exact) {
        matches.add(exact[0].toString())
        output.push(exact[1])
        cursor += exact[0].length
        continue
      }
      let partialLength = 0
      if (!flush) {
        for (const [needle] of replacements) {
          const length = Math.min(needle.length - 1, combined.length - cursor)
          if (
            length > partialLength &&
            combined
              .subarray(cursor, cursor + length)
              .equals(needle.subarray(0, length))
          ) {
            partialLength = length
          }
        }
      }
      if (partialLength === combined.length - cursor) {
        break
      }
      if (partialLength > 0) {
        output.push(combined.subarray(cursor, cursor + partialLength))
        cursor += partialLength
      } else {
        output.push(combined.subarray(cursor, cursor + 1))
        cursor += 1
      }
    }
    pending = Buffer.from(combined.subarray(cursor))
    const normalized = Buffer.concat(output)
    if (normalized.length > 0) {
      feed(normalized)
    }
  }
  backend.feed = data => write(Buffer.from(data), false)
  return {
    flush() {
      write(Buffer.alloc(0), true)
    },
    matched(search) {
      return matches.has(search)
    },
  }
}
