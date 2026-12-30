# Check what ships with cdxgen

The native CLI uses `cdxgen` to list the packages in a project.
It reads npm v3 lockfiles. It uses `synp` for Yarn Classic.

- Check the new version under `devDependencies` in `package.json`.
- Some packages leave out their license text. Check
  `.config/rolldown.cdxgen-sea.config.mjs` and `scripts/sea/rolldown-provenance.mjs`.
  Use text from the exact release of each package.
- Open `build/sea/*.manifest.json` for this build. Check the version,
  `sourceInventory`, and `thirdPartyNotices.flaggedObligationCount`.
  Review each flag in `tools/cdxgen/THIRD-PARTY-NOTICES.json` in the build.
- Keep `sourceVerification` set to `unverified`. The build lists file
  hashes. It does not match those files to the npm archives.
