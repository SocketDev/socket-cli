---
name: bump-coana
description: Update the pinned Coana CLI, native help snapshots, and changelog. Use when bumping Coana CLI.
allowed-tools: Read, Edit, Write, Bash, Glob
user-invocable: true
---

# Bump the Coana CLI

For a new release, check for the Socket CLI PR created by Coana's `Publish CLI` workflow (`publish-cli.yml`). It normally opens the PR and refreshes both Coana files in `src/vendor/`. Continue on that PR instead of opening a duplicate. Use these steps for a manual bump.

Take the exact Coana version as `$ARGUMENTS` in `X.Y.Z` form; ask if it is
missing. Read [the pin and snapshot notes](references/pin-and-snapshots.md).

1. Read the current version from `package.json` at `socket.build.dependencies.coana.version`
   as `$CURRENT_VERSION`. Copy the release's cache script to
   `src/vendor/coana-cache.generated.mjs`. Update `socket.build.dependencies.coana` using the
   release manifest's version, launcher SHA-256, and launcher size. Record the
   SHA-256 of the copied cache script in `cacheSha256`. Use a
   `coana-<version>` branch.
2. Refresh the native help snapshots:

   ```sh
   node scripts/refresh/snapshots/swap-version.mts \
     --dep coana --from "$CURRENT_VERSION"
   ```

   If the swap fails, fix the help layout or refresh the snapshots in a
   separate PR for `v1.x` with its current Coana pin. Once that PR lands, rebase
   the bump and rerun the swap. The bump check requires the exact swap output.
3. Add or replace the Unreleased changelog entry:

   ```sh
   node scripts/release/add-unreleased.mts \
     --replace-prefix 'Updated the Coana CLI to v ' \
     "Updated the Coana CLI to v \`$ARGUMENTS\`."
   ```

   Leave release headings and the top-level package version to the release
   workflow.
4. Run the same checks as the bump PR before committing:

   ```sh
   COANA_BASE_REF=origin/v1.x COANA_RELEASE_BRANCH="coana-$ARGUMENTS" \
     pnpm run check:coana-release
   pnpm run test:unit:snapshot-dependencies
   ```

   Create one signed conventional commit and open a PR against `v1.x`.
