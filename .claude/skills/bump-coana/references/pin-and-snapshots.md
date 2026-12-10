# Coana pin and snapshot paths

- Coana's release updates `socket.build.dependencies.coana` in `package.json`
  and copies the generated cache script to `src/vendor/coana-cache.generated.mjs`.
  The manifest pins the launcher and cache script. Socket CLI reads the Coana
  version from the manifest.
- `pnpm run check:coana-release` verifies the pin and cache hash. On a
  `coana-<version>` PR, it also checks the branch version, changed files,
  changelog entry, and native help snapshots against the base revision.
- The native CLI snapshots that print this version are listed under `coana` in
  `scripts/refresh/snapshots/dependencies.mts`. The checked-in files are the fix,
  scan-create, and scan-reach help snapshots.
- The [bump command](../SKILL.md) swaps the version in place to preserve the
  terminal row width.
- Coana runs from its Socket API download. SEA does not bundle it.
