import terminalLink from 'terminal-link'
import { describe, expect, it, vi } from 'vitest'
import colors from 'yoctocolors-cjs'

import { ColorOrMarkdown } from '../../../../src/utils/color-or-markdown.mts'

describe('ColorOrMarkdown terminal output', () => {
  it('uses terminal styles and supports links with and without URLs', () => {
    const formatter = new ColorOrMarkdown(false)

    expect(formatter.bold('warning')).toBe(colors.bold('warning'))
    expect(formatter.header('Summary')).toBe(
      colors.underline(`\n${colors.bold('Summary')}\n`),
    )
    expect(formatter.header('Details', 2)).toBe(colors.underline('\nDetails\n'))
    expect(formatter.hyperlink('Socket', undefined)).toBe('Socket')
    expect(formatter.hyperlink('Socket', 'https://socket.dev')).toBe(
      terminalLink('Socket', 'https://socket.dev', { fallback: true }),
    )
    expect(
      formatter.hyperlink('Socket', 'https://socket.dev', {
        fallback: false,
        fallbackToUrl: true,
      }),
    ).toBe(
      terminalLink('Socket', 'https://socket.dev', {
        fallback: (_text, url) => url,
      }),
    )
    expect(formatter.italic('note')).toBe(colors.italic('note'))
    expect(formatter.json({ ok: true })).toBe('{"ok":true}')
    expect(formatter.list([' first', 'second'])).toBe('first\nsecond\n')
  })
})

describe('ColorOrMarkdown Markdown output', () => {
  it('formats headings, links, JSON, and lists as Markdown', () => {
    const formatter = new ColorOrMarkdown(true)

    expect(formatter.bold('warning')).toBe('**warning**')
    expect(formatter.header('Summary')).toBe('\n# Summary\n')
    expect(formatter.header('Details', 3)).toBe('\n### Details\n')
    expect(formatter.hyperlink('Socket', undefined)).toBe('Socket')
    expect(formatter.hyperlink('Socket', 'https://socket.dev')).toBe(
      '[Socket](https://socket.dev)',
    )
    expect(formatter.italic('note')).toBe('_note_')
    expect(formatter.json({ ok: true })).toBe('```json\n{"ok":true}\n```')
    expect(formatter.list([' first', 'second'])).toBe('* first\n* second\n')
  })

  it('delegates indentation and trims the leading indent from list items', () => {
    const formatter = new ColorOrMarkdown(true)
    const indentSpy = vi.spyOn(formatter, 'indent')

    expect(formatter.indent('line', 2)).toContain('line')
    expect(formatter.list([' one', ' two'])).toBe('* one\n* two\n')
    expect(indentSpy).toHaveBeenCalledWith('line', 2)
    expect(indentSpy).toHaveBeenCalledWith(' one')
  })
})
