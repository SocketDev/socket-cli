# Copy your scan settings

Use `socket scan setup` to copy `repo`, `branch`, and `workspace` from a
Python CLI TOML or JSON file to a new `socket.json`. Both `socket ci` and
`socket scan create` read these defaults.

## Check your file first

Use a copy of your old file. Keep only the three keys above.
Keep your API token in your environment or CI secrets.

You can put the keys at the top of the file or under `socketcli`.
If the file has a `socketcli` section, Socket CLI reads that section alone.

```toml
[socketcli]
repo = "shop"
branch = "main"
workspace = "store"
```

For `team/shop`, use `shop` as the repo name. Use the name of the Socket
workspace that owns the repo.

```sh
socket scan setup --from-python socketcli.toml --dry-run
```

## Save the new file

```sh
socket scan setup --from-python socketcli.toml
```

If you already have a `socket.json`, write to a new folder. Then copy the
settings you need.

```sh
socket scan setup --from-python socketcli.toml ./imported
```

## Set the rest in CI

| Python setting | What to use in Socket CLI |
| --- | --- |
| `api_token` | Set `SOCKET_CLI_API_TOKEN` in your environment or CI secrets. |
| `target_path` | Run `socket scan create --cwd DIR .`. |
| `sub_paths`, `workspace_name` | Add `--workspace-name NAME` and one `--sub-path DIR` for each folder. |
| `reach`, `reach_min_severity` | Add `--reach --reach-min-severity high` to show high and critical findings. |
| `strict_blocking` | Run `socket ci --strict-blocking`. |

To use a different destination for one CI run, use `--repo`, `--branch`, or
`--workspace`. The API workspace selects where the scan and its baseline
live. The separate `--workspace-name` flag adds a suffix to the repo slug
for a named set of subpaths.
