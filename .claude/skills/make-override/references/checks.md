# Test an override

## Write a test

Add `test/unit/src/commands/optimize/packages/npm/<folder>.test.mts`.
Note the source and version of the tests you use.

Start with one thing the package must do. For example, `hasown` must
skip keys it gets from a prototype.

```ts
import { expect, it } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const { module: hasOwn } = setupNpmPackageTest(import.meta.url)

it('ignores inherited properties', () => {
  expect(hasOwn({}, 'toString')).toBe(false)
})
```

- If you split the tests, pass `{ package: '<folder>' }` as the second
  argument to `setupNpmPackageTest`. Use `requireOverride` from the same
  file to load a single file.
- Test errors and edge cases. Try each way to load the package, including
  the browser build if it has one.
- For shims, use `test/utils/npm-fallback.mts` to test with the built-in
  feature turned off.

## Check what ships

1. Run `pnpm run check:overrides` from the repo root. Check that your test
   ran. Fix any missing exports. Check the main path and each JavaScript
   path with and without `.js`.
2. In the package folder, run `npm pack --dry-run --ignore-scripts --json`.
   Look for all entry points, types, licenses, and notices.
   Fix the `files` list if any are missing.
3. From the repo root, run `git status --short --untracked-files=all`.
   For missing files, try `git check-ignore -v <path>`.
   Git hides package diffs by default. Run `git diff --text HEAD -- <path>`
   for tracked files. Read new files by hand.

## Check the native CLI

The native build packs files Git tracks. Keep scripts and runtime dependencies
out of the package. Check that Git tracks each file you need.

1. Run `pnpm run build:sea`. Use the new binary in `build/sea/` for each step.
2. In a test app with the original package and a lockfile, run
   `socket optimize --dry-run`. Look for the package in the plan.
3. Run `socket optimize`. Install from the lockfile. Check the app's import
   and run its tests. Run the preview again. It should show no changes.

## Check a published version

The local tests use the files in this repo. When you change a pin, test
the npm release too.

1. Read `package`, `name`, and `version` in `src/utils/registry-manifest.json`.
   In a fresh app, run `npm install --ignore-scripts --save-exact "<package>@npm:<name>@<version>"`.
   Use the exact release you plan to pin.
2. Check the name and version in `node_modules/<package>/package.json`.
   Run the same test case through the app's import. For a CLI, run its
   help command. For types, compile a call from the app.
3. If a check fails, keep the old pin. Report the version and the case
   that failed.
4. After you change the pin, rebuild the CLI. Run
   `socket optimize --pin --dry-run --json` in a clean app that uses
   the original package. Check the new alias and version in the plan.
