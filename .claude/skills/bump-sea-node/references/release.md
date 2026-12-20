# Check the Node release

Read `src/sea/.node-version` on the base branch. If it already matches,
report that and stop. Reuse any open PR for this version.

## Find the date and changes

Find the exact version in the [Node release list](https://nodejs.org/dist/index.json).
Use its `date` and set `tag` to its `version`, including the leading `v`.

```sh
gh api "repos/nodejs/node/releases/tags/${tag:?Set the Node tag first}" \
  --jq '{tag_name, published_at, html_url, body}'
```

Check that the tag matches. If GitHub has no release page, look for that tag in the
[Node changelog](https://github.com/nodejs/node/tree/main/doc/changelogs).
Link to the exact release or entry.

Read the full list of changes. Look for changes to SEA, the virtual file
system (VFS), and calls to system code (FFI). Follow the linked change
if the note is vague. Check where Socket uses it before you claim a benefit.
Check that Node still supports the `--build-sea` flag and the `vfsArchive`
setting used by [the builder](../../../../src/sea/build-sea.mts).

## Check the downloads

```sh
curl -fsSL "https://nodejs.org/dist/${tag:?Set the Node tag first}/SHASUMS256.txt"
```

Match `nativeTargets` in `scripts/release/packages.mts` to `TARGETS` in
`src/sea/build-sea.mts`. Windows packages use `win32`. Node files use `win`.
Check both the app build and `scripts/setup/release-tools.sh`.

| System | App build | Runner setup |
| --- | --- | --- |
| Mac and Linux | `node-<tag>-<target>.tar.gz` | `node-<tag>-<target>.tar.xz` |
| Windows | `node-<tag>-win-<arch>.zip` | Same zip |

Use the build target, such as `darwin-arm64`. Each file needs one SHA-256
hash. Check that each URL works. If a file is missing or has no
unique hash, stop and name the target. Leave the pin alone.
