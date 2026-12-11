# Socket CLI release lanes

The workflow is `.github/workflows/publish-npm.yml`. It prepares a version PR
first; publishing is a separate dispatch after that PR is merged.

| `release-lane` | npm packages | npm dist-tags |
| --- | --- | --- |
| `paired` (default) | All nine packages | `latest` and `rc-2.1.1` |
| `v1.x` | `socket`, `@socketsecurity/cli`, `@socketsecurity/cli-with-sentry` | `latest` |
| `v2-rc` | `socket` launcher and five exact-version platform packages | `rc-2.1.1` |

The package list is enforced by `scripts/release/packages.mts`. The build
matrix is defined in `scripts/build-package-matrix.mts`. Prerelease versions
come from `.config/release.json`; keep the `rc` identifier and configured
dist-tag. Never publish an RC as `latest` or promote this track to stable.

The `release-pr` workflow derives the next patch or minor version for v1.x
unless `release-as` is required for a breaking release. A dry run prints the
proposed versions and the stable changelog, when selected. Set `dry-run=false`
when the user asks to create the release preparation PR.

The source manifest stays private at `0.0.0`. Stable prep updates
`socket.publish.npm.version`. The publish job copies that version into the
npm package manifest and clears the private flag.

Keep changelog entries for stable releases. An RC-only preparation updates
`socket.publish.sea.version` in `package.json` and leaves `CHANGELOG.md`
untouched. A paired preparation adds a changelog section for the stable
version only. GitHub finalizes native RCs with a version tag and no release
notes.

After merging, dispatch `mode=publish` with the same `release-lane` on
`v1.x`. Publishing selects the latest merged preparation for that lane.
Use `v1.x` or `v2-rc` to stage one side of a merged paired preparation
independently. Publishing requires explicit dist-tag support from pnpm and the
expected dist-tag for every selected release. Approve the RC platform stages
before the launcher.
Each GitHub release is finalized after its npm packages become public.
