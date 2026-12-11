# Scan part of a repository

The Socket Python CLI uses `--target-path` for the repository root. Use
`--cwd` for that root in Socket CLI. Both use `--sub-path` and
`--workspace-name` to scan a named part of the repository.

```sh
socket scan create --cwd ./shop --repo shop --workspace-name web \
  --sub-path apps/web --sub-path packages/ui
```

This scans both directories together under `shop-web`. Git branch and
repository settings still come from the scan root. Use a separate name and
command for each workspace that needs its own scan history.

Pass each directory as a literal path under the root. Within those directories,
discovery skips linked files and directories, including linked manifests and
build roots. Use `--workspace` to
select the Socket organization workspace that owns the repository.
