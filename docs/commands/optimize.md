# `socket optimize`

## Shrink PNG and SVG files

Preview one file or a folder. Add `--write` to replace only the files that
get smaller and pass the pixel check. Images stay on your machine.

```sh
socket optimize --images ./assets
socket optimize --images ./assets --write
socket optimize --images logo.svg --csv report.csv
```

**After ↑** shows the smallest images first. Click a heading to sort.
Click again to flip the order. ↑ means low to high. ↓ means high to low.
Only the column you sort by has an arrow. **File** puts `logo2.png`
before `logo10.png`.

**Status ↑** lists images you can save first, then saved, skipped, unchanged,
and failed images. **Status ↓** puts errors first.

The table uses 1,000 bytes per kB. CSV and JSON show exact bytes.

In the native CLI, use ↑ and ↓ to pick a file. Use `+` and `-` to zoom.

- Click **💾** or press Enter. Pick a folder for the smaller copy.
- Click **all images (42) 💾** or press `s`. Pick one folder for all 42 copies.
  Socket keeps the subfolders so files with the same name stay apart.
- Choose **Cancel** to go back. No files change.

Socket saves new copies and leaves existing files alone.

Socket checks each file again before it saves. If you edited a file, it
keeps your edits and moves on.

- **✓** means saved. A hyphen (`-`) means no smaller file passed the check.
- Click **⏭** (skipped) or **✖** (error) to see the reason. Press `esc` to close.
  After a fix, press Enter to check the image again. This won’t save it.

Use `--dry-run` to hide the save actions. To save just the report,
click **csv 💾**. Pick a folder and a new file name that ends in `.csv`.
Linux needs GTK 3 to show the file picker.

In scripts, over SSH, or in the npm CLI, use `--csv <path.csv>` to save
a report. Use `--write` only if you want to replace the originals.

Socket checks every PNG pixel, including transparency. It renders SVGs at
1× and 2× and checks both sizes. It skips files it can't verify, such as
animated PNGs and SVGs that need fonts. The first PNG run downloads and
checks Oxipng. You don't need a Socket token or a package file.

To save memory, Socket checks up to 16 million pixels per SVG render.
At 2×, both width and height double. That makes four times as many pixels.
If Socket skips a large SVG, it keeps the original. Export a copy with
up to 4 million pixels, such as 2,000 × 2,000, and run the command on it.

## Update dependencies

Add or update `@socketregistry` package overrides in the current project. The
command requires a valid `package.json` and a nonempty lockfile. It updates
the lockfile when needed.

Use Node.js 18.20.8 or later. For an npm project, use npm 10.8.2 or later.

```sh
socket optimize
socket optimize ./path/to/project --pin
socket optimize --dry-run --json
```

By default, overrides apply to production and development dependencies. Use
`--prod` to limit them to production dependencies on supported package
managers. Bun and Yarn Berry do not support `--prod`.

Use `--dry-run` to see which files and overrides would change. Add `--json`
to read those changes in a script.

## Where packages come from

The npm CLI uses packages from npm. Use `--pin` to pick the exact release
in the CLI's package list.

The native CLI has its own copy of each package. Each copy is pinned, so
you can skip `--pin`. Your app keeps the same import names.

Some built-in copies work with a set range of upstream versions. The
native CLI checks the version in your lockfile and skips it if it falls
outside that range.

1. Run `socket optimize --dry-run` at the project root. Review the plan.
2. Run `socket optimize`. It saves just the packages you need in
   `.socket/vendor/optimize/`.
3. Run your usual install and tests. Commit the new `.tgz` files with the
   lockfile and any settings that changed. Check that Git includes them.
   Your team and CI need those files to install the same code.

| Package manager | What the native CLI changes |
| --- | --- |
| npm | `package-lock.json` or `npm-shrinkwrap.json`, or both. Use lockfile v2 or v3. |
| Bun | `bun.lock`. Convert `bun.lockb` to text first. |
| Yarn Classic | `yarn.lock`. |
| Yarn Berry | `resolutions` in `package.json`. Yarn updates the lockfile. |
| pnpm | `overrides` in `pnpm-workspace.yaml` for v11 and up, or `pnpm.overrides` in `package.json` for older versions. pnpm updates the lockfile. |

For native `--prod` with pnpm older than 10.23, run your usual install
first so Socket can read the production tree. Newer pnpm versions can
read it from the lockfile.

If you create a new lockfile, run `socket optimize` again.

## Check pnpm overrides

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
