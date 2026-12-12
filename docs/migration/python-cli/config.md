# Import scan defaults

Copy `repo`, `branch`, and `workspace` from TOML or JSON into a new `socket.json`.

```sh
socket scan setup --from-python socketcli.toml
```

Add `--dry-run` to check the file first. If you have a `socket.json`, write to a
new folder, then copy the settings you need.

```sh
socket scan setup --from-python socketcli.toml ./imported
```

Put the keys at the top of the file or in a `socketcli` section. If the
section exists, the CLI reads only that section.

```toml
[socketcli]
repo = "shop"
branch = "main"
workspace = "store"
```

For `team/shop`, use `shop` as the repo name. Set `workspace` to the Socket
workspace that owns the repo. To use a different branch for one scan, run
`socket scan create . --branch release`.

If the import stops on an unknown key, make a copy of the file. Remove that
key from the copy. Use a flag or CI setting for it instead.

| Python setting | Where to set it |
| --- | --- |
| `api_token` | Set `SOCKET_CLI_API_TOKEN` in your environment or CI secrets. |
| `target_path` | Run `socket scan create --cwd DIR .`. |
| `sub_paths`, `workspace_name` | Pass `--workspace-name NAME` and one `--sub-path DIR` per folder. |
| `reach`, `reach_min_severity` | Pass `--reach --reach-min-severity high` to `socket scan create` for high and critical findings. |
| `strict_blocking` | Run `socket ci --strict-blocking`. |
