# Coana pin and snapshot paths

- Coana's release supplies `src/vendor/coana-release.generated.json` and
  `src/vendor/coana-cache.generated.mjs`. The JSON pins the launcher and the
  cache script. Socket CLI reads the Coana version from the JSON.
- `pnpm run check:coana-release` verifies the pin and cache hash. On a
  `coana-<version>` PR, it also checks the branch version, changed files,
  changelog entry, and native help snapshots against the base revision.
- The native CLI snapshots that print this version are listed under `coana` in
  `scripts/refresh/snapshots/dependencies.mts`. The checked-in files are the fix,
  scan-create, and scan-reach help snapshots.
- Use `node scripts/refresh/snapshots/swap-version.mts --dep coana --from <old>` to
  preserve the terminal row width without a native build. Follow the
  [bump steps](../SKILL.md) if the swap fails.
- Coana runs from its Socket API download. SEA does not bundle it.
