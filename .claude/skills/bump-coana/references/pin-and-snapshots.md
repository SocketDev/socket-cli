# Use the Coana release file

1. Get `manifest.json` from the Coana release you want.
   Save it outside the repo. Set `ARTIFACTS` to the folder that holds it.
2. Start a clean `coana-<version>` branch from the latest `origin/v1.x`.
   Run these steps from the repo root.

```sh
pnpm install --frozen-lockfile
pnpm run bump:coana "$ARTIFACTS/manifest.json"
```

If the result says `"updated": false`, the release already matches. Stop here.

## Check the changes

- In `package.json`, check `socket.build.dependencies.coana`.
  The version, SHA-256 hash, and file size must match the CLI release.
  The script reads the manifest. It does not fetch the archive.
- Check the note under `Unreleased` and the help screens for `ci`, `fix`,
  `scan create`, and `scan reach`.
- If the version won't fit, fix the help screen in a separate PR.
  Use the current version on `v1.x` for that fix. Once it lands, rebase
  the update branch and run the bump again.

Make one signed commit. Open a PR against `v1.x`.
