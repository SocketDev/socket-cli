# Set the pin and test the build

1. Put the exact version on one line in `src/sea/.node-version`.
   Leave off the leading `v`. Keep the npm test jobs on their own versions.
2. Use that Node version in your shell. Check `node -v` and `pnpm exec node -v`.
   Both must match the pin. Build on the OS and CPU you want to test.
3. Run these commands from the repo root.

```sh
pnpm run build:sea
pnpm run test:unit test/unit/sea/version.test.mts \
  test/unit/sea/build-sea.test.mts test/unit/src/sea/build-sea.test.mts
pnpm run test:sea
```

The build updates the marked version in `src/sea/README.md`.
Check that change in the diff. Read the new manifest for your target
in `build/sea/`.

| Field | What to check |
| --- | --- |
| `application.version` | Matches `socket.publish.sea.version` in `package.json`. |
| `payloads[]` with `id` set to `node-runtime` | Its `version` matches the new pin. |

If a test fails, check the runner's Node version and the new manifest first.
Rebuild after a pin change. Use the [build guide](../../../../src/sea/README.md)
for smoke tests and snapshots. List each system you tested and any you missed.
