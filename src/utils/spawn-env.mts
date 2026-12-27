export function spawnEnv(
  overrides?: NodeJS.ProcessEnv,
  platform = process.platform,
  inherited = process.env,
): NodeJS.ProcessEnv {
  if (platform !== 'win32') {
    return Object.assign(
      Object.create(null) as NodeJS.ProcessEnv,
      inherited,
      overrides,
    )
  }
  const env: NodeJS.ProcessEnv = Object.create(null)
  const names = new Set<string>()
  // Like Node's Windows spawn, keep the first spelling in sort order. Apply
  // explicit overrides before inherited values, including undefined removals.
  for (const source of [overrides, inherited]) {
    if (source) {
      for (const name of Object.keys(source).sort()) {
        const key = name.toUpperCase()
        if (!names.has(key)) {
          names.add(key)
          env[name] = source[name]
        }
      }
    }
  }
  return env
}
