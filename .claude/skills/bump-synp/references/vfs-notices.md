# Check Yarn Classic support

The native CLI needs both `synp` and `cdxgen` for Yarn Classic.
The project must have a `node_modules` folder.

- Check the `synp` version under `devDependencies` in `package.json`.
  The build uses `scripts/sea/stage/synp.mts` to put it in `tools/synp`.
- Check the Yarn Classic test in the native build. Open the new
  `build/sea/*.manifest.json`. Check the version, license, and
  `thirdPartyNotices.flaggedObligationCount`. Review each flag in
  `tools/synp/THIRD-PARTY-NOTICES.json` in the build.
- Keep `sourceVerification` set to `unverified`. The build records a
  hash for the bundle. It does not check each file against the npm archive.
