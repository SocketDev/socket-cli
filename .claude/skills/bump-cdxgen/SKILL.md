---
name: bump-cdxgen
description: Updates @cyclonedx/cdxgen. Use it when the native CLI needs a new version.
---

# Update cdxgen

1. Check that `$ARGUMENTS` names one exact release. Ask if it's missing.
2. [Check the source and license files](references/vfs-provenance.md).
3. Run `pnpm add -D --save-exact "@cyclonedx/cdxgen@$ARGUMENTS"`.
   Check the diff in `package.json` and `pnpm-lock.yaml`.
4. Check each new or changed package. Fix any gaps in its license text
   or notices. Run the tests. Build on a supported host.

```sh
pnpm run test:unit \
  test/unit/sea/build-sea.test.mts test/unit/sea/runtime.test.mts
pnpm build:sea
```

Find `cdxgen-api` in `build/sea/*.manifest.json`. Flag any gaps.
Make one signed commit. Use the Conventional Commits format.
Open a PR against `v1.x`.
