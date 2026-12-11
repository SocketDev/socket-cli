# `socket optimize`

Add or update `@socketregistry` package overrides in the current project. The
command requires a valid `package.json` and a nonempty lockfile. It updates
the lockfile when needed.

For an npm project, use npm 10.8.2 or later. Node.js 18.0.0 ships with npm 8.6.0.
If you use Node.js 18, you need at least 18.17.0 to run npm 10.8.2.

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

Use `socket optimize --list-overrides` with pnpm 12 or later to see which
overrides Socket added and which packages still appear in the lockfile. Add
`--json` for the full list. This command only reads the project.

Socket records its pnpm workspace overrides in `.socket-optimize.json`.
Commit this file with the workspace and lockfile to share the record with
your team. Run the command from the project that owns the workspace settings
and lockfile. Existing pins and values you edit are listed for manual review.
When optimize sees that you changed or removed a pin, it drops its ownership
record on the next apply.

Use `socket optimize --prune --dry-run` to preview unused overrides that
Socket can remove. Run `socket optimize --prune` to apply the changes.
Socket checks each removal offline with pnpm 12 or later. It keeps a pin
if any workspace dependency, version, or integrity hash would change, or
if pnpm cannot verify the result.
