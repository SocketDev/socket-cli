# Manual Coana release bump

1. Get `manifest.json` from the matching Coana release. Save it outside the
   Socket CLI checkout.
2. Start a clean `coana-<version>` branch from the latest `origin/v1.x`.
   Run `pnpm install --frozen-lockfile`, then pass the manifest to the command:

   ```sh
   pnpm run bump:coana "$ARTIFACTS/manifest.json"
   ```

3. Review the diff. Create one signed commit and open a PR against `v1.x`.
   If the command reports `updated: false`, the pin already matches the release.

The command checks the version, archive checksum, and size. It writes them to
`package.json` under `socket.build.dependencies.coana`. It also refreshes the
unreleased changelog and the fix, scan-create, and scan-reach help snapshots.

If a help snapshot cannot fit the new version, fix the layout or refresh the
snapshots on `v1.x` with the current pin in a separate PR. Rebase the bump and
rerun the command after the fix lands.
