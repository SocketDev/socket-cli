# Pick a release

The `release-lane` input tells `publish-npm.yml` which packages to prep.

| Request | Set `LANE` to | What goes in the release |
| --- | --- | --- |
| `v1` or stable | `v1.x` | `socket`, `@socketsecurity/cli`, and `@socketsecurity/cli-with-sentry` |
| `native` | `v2-rc` | The `socket` launcher and one package per OS and CPU pair |
| `paired` | `paired` | Both sets |

See `scripts/release/packages.mts` for the full list.
The native build is a release candidate (RC).
Never tag it as `latest`.

## Check the plan

- **Stable.** The workflow picks a patch or minor bump from the commits.
  For a breaking change, stop for a human to choose `release-as`.
  Check `socket.publish.npm.version` and the new changelog section.
  Stable releases use `latest`.
- **Native.** Check `socket.publish.sea.version`. Match the RC series
  and npm tag to `.config/release.json`. An RC gets no changelog section.
- **Paired.** Check both versions. Only the stable release gets a
  changelog section.

Both fields are in `package.json`. Keep it private at `0.0.0`.
If the log says the version is ready, look for the PR. Share its link.

## After the PR merges

Publishing is a separate task. Use the same lane to stage the release.
For a paired PR, you can stage each side on its own.
Check each npm tag before you approve a stage. Approve the platform
packages before the launcher. GitHub waits for all packages for that
version to go public.
See the [release steps](../../../../src/sea/README.md#release-recovery).
