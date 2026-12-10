---
name: bump-coana
description: Prepare and open a Socket CLI PR for a Coana release.
allowed-tools: Read, Bash, Glob
user-invocable: true
---

# Bump the Coana CLI

Use the exact release version as `$VERSION`. Check for an open
`coana-$VERSION` PR first. Continue on that PR if it exists.

1. Download `manifest.json` from the `github-release` artifact and
   `coana-cache.mjs` from the `coana-cache` artifact of the same Coana
   publish run. Put both artifacts outside the Socket CLI checkout.
2. Start a clean `coana-$VERSION` branch from the latest `origin/v1.x`.
   Install Socket CLI's pinned dependencies with `pnpm install --frozen-lockfile`.
3. Run the bump script. It writes the pin, cache script, changelog, and help
   snapshots, then checks the diff:

   ```sh
   pnpm run bump:coana --version "$VERSION" \
     --manifest "$ARTIFACTS/github-release/manifest.json" \
     --cache "$ARTIFACTS/coana-cache/coana-cache.mjs"
   ```

4. Review the diff. Create one signed commit titled
   `chore(coana): bump the Coana CLI to <version>` and open a PR against `v1.x`.
   If the script reports `updated: false`, the pin and cache already match that
   release.

If a help snapshot cannot fit the version, fix the layout or refresh the
snapshots on `v1.x` with the current pin in a separate PR. Rebase the bump and
rerun the command after the fix lands. See [the pin and snapshot notes](references/pin-and-snapshots.md).
