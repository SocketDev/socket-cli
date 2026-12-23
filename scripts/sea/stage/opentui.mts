type Asset = { key: string; source: string }

export function selectOpenTuiLibrary(
  assets: readonly Asset[],
  target: { platform: string; arch: string; libc?: 'glibc' | 'musl' },
  filename: string,
) {
  const libcSuffix =
    target.platform === 'linux' && target.libc === 'musl' ? '-musl' : ''
  const expected = `@opentui/core-${target.platform}-${target.arch}${libcSuffix}/${filename}`
  let library: Asset | undefined
  for (const asset of assets) {
    const { key } = asset
    if (key === expected && !library) {
      library = asset
    } else if (
      key === '@opentui/core/parser.worker.js' ||
      key === 'web-tree-sitter/tree-sitter.wasm' ||
      (key.startsWith('@opentui/core/assets/') &&
        (key.endsWith('.wasm') || key.endsWith('.scm')))
    ) {
      // Our controls render plain text and never start the syntax parser.
      continue
    } else {
      throw new Error(`Unexpected OpenTUI asset ${key} for ${expected}`)
    }
  }
  if (!library) {
    throw new Error(`Missing OpenTUI library ${expected}`)
  }
  return library
}
