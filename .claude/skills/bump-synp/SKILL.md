---
name: bump-synp
description: Updates synp. Use it to change the tool that reads Yarn Classic lockfiles.
---

# Update synp

1. Check that `$ARGUMENTS` names one exact release. Ask if it's missing.
2. Read [what to check for Yarn Classic](references/vfs-notices.md).
3. Run `pnpm add -D --save-exact "synp@$ARGUMENTS"`.
   Check the diff in `package.json` and `pnpm-lock.yaml`.
4. Run the tests. Build on a supported host.

```sh
pnpm run test:unit \
  test/unit/sea/build-sea.test.mts test/unit/sea/runtime.test.mts
pnpm build:sea
```

Find `synp-api` in `build/sea/*.manifest.json`.
Flag gaps in the source or license list.
Make one signed commit. Use the Conventional Commits format.
Open a PR against `v1.x`.
