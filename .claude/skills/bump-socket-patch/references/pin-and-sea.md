# Check Socket Patch

Check `dependencies.@socketsecurity/socket-patch` in `package.json`.
Check the new version and its platform packages in `pnpm-lock.yaml`.

## On a host that can build the native CLI

Run `pnpm snapshots:refresh:dep socket-patch`. This builds the CLI and
updates the help and version screens. Review each change.

Open the new `build/sea/*.manifest.json`. Check the `socket-patch`
version, file hash, and license for this target. If a tool or license
changed, check it against the release.
See the [build notes](../../../../src/sea/README.md).

## If you can't build here

Set `OLD_VERSION` to the version you saved. Change just the version text.

```sh
node scripts/refresh/snapshots/swap-version.mts --dep socket-patch --from "$OLD_VERSION"
```

This skips the build and help checks. Report which checks still need to
run. If the old text is missing or the new text won't fit, use the full
refresh on a supported host.
