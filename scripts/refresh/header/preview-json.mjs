// Highlight valid JSON in place without parsing and rewriting its values.
// Match a whole quoted string first so escapes, punctuation and words like
// "null" inside it never become separate tokens.
export function renderPreviewJson(target, json) {
  const doc = target.ownerDocument
  const fragment = doc.createDocumentFragment()
  const beforeColon = /\s*:/uy
  const tokens =
    /"(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/gu
  let start = 0
  for (const match of json.matchAll(tokens)) {
    const token = match[0]
    // Brackets, braces, commas, colons and whitespace keep the base color.
    fragment.append(json.slice(start, match.index))
    start = match.index + token.length
    const span = doc.createElement('span')
    if (token[0] === '"') {
      // Only an object key can be followed by a colon, at any depth.
      beforeColon.lastIndex = start
      span.className = beforeColon.test(json) ? 'json-key' : 'json-string'
    } else if (token === 'null') {
      span.className = 'json-null'
    } else if (token === 'true' || token === 'false') {
      span.className = 'json-boolean'
    } else {
      span.className = 'json-number'
    }
    span.textContent = token
    fragment.append(span)
  }
  fragment.append(json.slice(start))
  target.replaceChildren(fragment)
}
