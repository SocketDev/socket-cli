---
name: bump-socket-patch
description: Updates @socketsecurity/socket-patch and its help screens. Use it to change the version of Socket Patch in the CLI.
---

# Update Socket Patch

1. Check that `$ARGUMENTS` names one exact release. Ask if it's missing.
   Note the old version in `package.json`.
2. Update the package and its note under `Unreleased`.
   Leave the CLI version and release headings alone.

```sh
pnpm add --save-exact "@socketsecurity/socket-patch@$ARGUMENTS"
node scripts/release/add-unreleased.mts \
  --replace-prefix 'Updated @socketsecurity/socket-patch to v' \
  "Updated @socketsecurity/socket-patch to v$ARGUMENTS."
```

3. [Refresh the screens and check the build](references/pin-and-sea.md).
4. Run the tests.

```sh
pnpm run test:unit:snapshot-dependencies
pnpm run test:unit test/unit/sea/build-sea.test.mts
```

Keep the diff to this update. Make one signed commit.
Use the Conventional Commits format.
Open a PR against `v1.x` with the title
`build(deps): update Socket Patch to v<version>`.
