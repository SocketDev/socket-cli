# `socket optimize`

Add or update `@socketregistry` package overrides in the current project. The
command requires a valid `package.json` and a nonempty lockfile. It updates
the lockfile when needed.

```sh
socket optimize
socket optimize ./path/to/project --pin
socket optimize --dry-run --json
```

By default, overrides apply to production and development dependencies. Use
`--prod` to limit them to production dependencies on supported package
managers. Bun and Yarn Berry do not support `--prod`. Use `--pin` to pin
overrides to the latest version.

Use `--dry-run` to see which files and overrides would change. Add `--json`
to read those changes in a script.

For pnpm 11 and later, Socket writes pnpm overrides in the root
`pnpm-workspace.yaml`. Socket reads the dependency graph from the lockfile
and includes development dependencies unless you pass `--prod`. This works
before `node_modules` has been installed.
