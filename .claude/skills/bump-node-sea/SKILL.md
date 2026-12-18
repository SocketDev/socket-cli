---
name: bump-node-sea
description: Updates Node in the native CLI. Use it to change src/sea/.node-version.
---

# Update Node in the native CLI

1. Read the exact Node release from `$ARGUMENTS`. Ask if it's missing.
2. [Check each build target](references/pin-and-qualification.md).
3. Write the version to `src/sea/.node-version`. Leave off the first `v`.
4. Build on the OS and CPU you plan to test. Run the tests.

```sh
pnpm build:sea
pnpm run test:unit \
  test/unit/sea/version.test.mts test/unit/sea/build-sea.test.mts
```

Check that the build wrote the new version to `src/sea/README.md`.
List which builds you tested. Add a changelog note if the change
affects a CLI we ship.

Make one signed commit. Use the Conventional Commits format.
Open a PR against `v1.x`.
