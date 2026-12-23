---
name: bump-uv
description: Updates uv. Use it to set the version or file hashes in scripts/sea/stage/uv-pins.json.
---

# Update uv

1. Check that `$ARGUMENTS` names one exact release. Ask if it's missing.
2. [Check the files for each target](references/pin-and-verification.md).
   Update `scripts/sea/stage/uv-pins.json`.
3. Run the tests. Build for each target you can test.

```sh
pnpm run test:unit \
  test/unit/sea/build-sea.test.mts test/unit/sea/runtime.test.mts
pnpm build:sea
```

Check the new `uv` entry in `build/sea/*.manifest.json`.
List the builds you tested. If the change affects users, note it in
the changelog.

Make one signed commit. Use the Conventional Commits format.
Open a PR against `v1.x`.
