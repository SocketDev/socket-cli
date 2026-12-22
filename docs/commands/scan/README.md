# Scan a project

[Set up scan access](../../cli-reference.md#sign-in). Run `socket scan create .`
to scan the current folder. Add `--report` to wait for the results.

To scan one part of a repo, [pick a workspace](workspace.md).
For a build job, [use `socket ci`](../ci.md). You can also
[save a list of the files you sent](submitted-files.md).

## Choose which files to scan

Use these flags with `socket scan create` or `socket ci`. Run
`socket scan create --help` to see which flags your build supports.

| Flag | What it does |
| --- | --- |
| `--excluded-ecosystems npm,pypi` | Skip npm and PyPI manifests, even if you name them. |
| `--include-dirs coverage,node_modules` | Search folders with these names at any depth. |
| `--include-module-folders` | Search `node_modules`, `bower_components`, and `jspm_packages`. |

Use names from your org’s list of supported file types. You can repeat
`--excluded-ecosystems` or pass a JSON array. Socket already checks
`jspm_packages` by default.

Git and project ignore rules still apply. So do `--exclude-paths` and the
rules for Python virtual environments. If you include `node_modules`,
Socket skips symbolic links across the scan, even ones you name.

With these filters, CI runs a fresh scan. For example, this job checks
installed modules and skips PyPI manifests.

```sh
socket ci --include-module-folders --excluded-ecosystems pypi
```

Bazel and uv build their own file lists. Leave these filters out when
you use `--bazel` or `--uv-members`.

## Scan part of a uv workspace

Pick the folders you want to check. Each needs a `pyproject.toml` file
and a `uv.lock` file in that folder or its workspace root.

```sh
socket scan create --uv-members ./packages/api ./packages/worker
```

Use a version of uv that supports `uv export --format cyclonedx1.5`.
Socket 1 looks for uv on your `PATH`. For a native build without uv,
set `SOCKET_CLI_UV_PATH` to the full path to uv.

The export runs offline with `--frozen`. It uses the locked versions and
installs nothing.

The scan covers the packages each member needs, including local packages,
extras, and all groups. Packages used only by groups count as development
dependencies. You can pick members from more than one workspace.

Socket writes a list of packages to `socket-uv-cdx.json` in each folder.
It stops if the file exists. It uploads just these lists and removes them
when the scan ends, even on a failure, Ctrl-C, or SIGTERM.

Use `--read-only` to make the lists without an upload. Use `--dry-run`
to check the flags without running uv. With `--reach`, pick one folder.
Leave out `--auto-manifest` and `--dynamic-sbom-inference`.

## Check if your code can reach a flaw

This check needs an Enterprise plan.

```sh
socket scan create . --reach
```

Socket checks all risk levels by default. If your build supports
`--reach-min-severity`, add it to this command or to `socket scan reach`.
Pick `info`, `low`, `moderate`, `high`, or `critical`.

For example, `--reach-min-severity high` checks high and critical flaws.
Flaws with no rating always count. This flag leaves your scan policy and
package alerts in place.

### How Socket checks for risk

- **Full app reachability** checks for a path from your code to the flaw.
- **Precomputed reachability** uses saved results to check paths between
  packages. The `--reach-continue-on-*` flags let you use saved results
  for some errors.
- **Dependency reachability** checks which packages your app uses.
  This can filter out flaws in unused packages.

You can [save the results as SARIF](reach-sarif.md) for code scanning.

### Network access

Allow access to the hosts the scan needs.

| Host | Why the scan needs it |
| --- | --- |
| `api.socket.dev` | Socket checks access and gets download links. |
| `storage.googleapis.com` | Socket gets the Coana tools it needs. Some native builds include the engine. |
| Your package registries, such as `registry.npmjs.org` | The engine can install missing packages. |

If a download fails, the scan can stop. A failed install can leave a flaw
marked `INSTALL ERROR` with no reach result. To use only installed packages,
pass `--reach-disable-dependency-downloads`.

To reuse the tools in CI, keep `$XDG_CACHE_HOME/socket/coana` between runs.
The default path is `~/.cache/socket/coana`.

If a download needs a proxy, use a Node.js build that supports
`NODE_USE_ENV_PROXY`. For example, run this on Node.js 24.5 or later.

```sh
HTTPS_PROXY=http://proxy.example.com:3128 NODE_USE_ENV_PROXY=1 socket scan reach .
```
