# Coana pin and snapshot paths

- `package.json` stores the Coana version, launcher checksum and size, and
  cache checksum under `socket.build.dependencies.coana`.
- Socket CLI vendors the executable cache helper at
  `src/vendor/coana-cache.generated.mjs` and ships it as `dist/coana-cache.mjs`.
- `pnpm run check:coana-release` verifies the pin and cache hash. On a
  `coana-<version>` PR, it also checks the branch version, changed files,
  changelog entry, and native help snapshots against the base revision.
- The native CLI snapshots that print this version are listed under `coana` in
  `scripts/refresh/snapshots/dependencies.mts`. The checked-in files are the fix,
  scan-create, and scan-reach help snapshots.
- The [bump command](../SKILL.md) swaps the version in place to preserve the
  terminal row width.
- Coana runs from its Socket API download. SEA does not bundle it.
