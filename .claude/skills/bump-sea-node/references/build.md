# Set the pin and test the build

1. From the repo root, run the script with `curl` and `gpgv` on your path.

   ```sh
   node scripts/release/update-node-pins.mts "${tag:?Set the Node tag first}"
   ```

   The script downloads Node’s public release keys and checks the file’s SHA-256
   hash. It uses those keys and `SHASUMS256.txt.sig` to verify `SHASUMS256.txt`.
   It then writes all eight hashes to `.config/release-tools.json` and sets
   `src/sea/.node-version`. Check both files. If neither changed, stop here.
   Leave the npm test jobs on their own versions.

   If the signature fails, stop. Never skip this check. If Node has changed
   its keys, review the new [Node release keys](https://github.com/nodejs/release-keys)
   and confirm the signer. Update `keyRevision` and the SHA-256 of
   `gpg-only-active-keys/pubring.kbx` in the script, then run it again.
2. Use that Node version in your shell. Check `node -v` and `pnpm exec node -v`.
   Both must match the pin. Build on the OS and CPU you want to test.
3. Run these commands from the repo root.

```sh
pnpm run build:sea
pnpm run test:unit test/unit/sea/version.test.mts \
  test/unit/sea/build-sea.test.mts test/unit/scripts/sea/build.test.mts \
  test/unit/scripts/setup/release-tools.test.mts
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
