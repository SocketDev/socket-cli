# Update Coana by hand

1. Save the release’s `manifest.json` outside the Socket CLI repo. Keep it whole.
2. Start a clean `coana-<version>` branch from the latest `origin/v1.x`.
3. Run `pnpm install --frozen-lockfile`, then `pnpm run bump:coana /path/to/manifest.json`.
4. Stop if you see `updated: false`. The pin already matches.
5. Check the pin, changelog and help snapshots. Sign one commit and open a PR against `v1.x`.

The pin lives in `package.json` at `socket.build.dependencies.coana`.
It saves the version, SHA-256, size, and `cache` rules.
Old releases use the default cache paths.

If a rule fails the check, keep it in the file. Check the release first.
If the reader needs a fix, send it in a separate PR.

If the new version does not fit a help snapshot, fix the layout on `v1.x`
with the current pin. Then rebase and run the bump again.
