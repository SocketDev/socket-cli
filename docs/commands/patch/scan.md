# `socket patch scan`

Socket can edit files without asking. Check the changes first.

```sh
socket patch scan --dry-run
```

Run the scan again to make the changes.

```sh
socket patch scan
```

Follow the [steps for your patch mode](README.md#apply-a-patch).

Use `--cwd` to pick a folder or `--global` to scan global npm packages.
Use `--ecosystems` to limit the scan. Add `--json` to get the results as JSON.
Run `socket patch scan --help` to see all options.
