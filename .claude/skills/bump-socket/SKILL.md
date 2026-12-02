---
name: bump-socket
description: Prepare the next Socket CLI npm release as a paired release or a standalone stable or native release.
user-invocable: true
---

# Prepare a Socket CLI release

Take `paired`, `v1`, or `native` as `$ARGUMENTS`; ask if the lane is missing or unclear.
Use the release workflow; do not edit package versions or changelog headings
by hand. Read [the release lanes](references/release-lanes.md), then dispatch a
dry run for the requested lane:

```sh
# Stable v1.x and native 2.1 prerelease
gh workflow run publish-npm.yml --ref v1.x \
  -f mode=release-pr -f dry-run=true -f release-lane=paired

# Stable v1.x only
gh workflow run publish-npm.yml --ref v1.x \
  -f mode=release-pr -f dry-run=true -f release-lane=v1.x

# Native 2.1 prerelease: socket launcher and five platform packages
gh workflow run publish-npm.yml --ref v1.x \
  -f mode=release-pr -f dry-run=true -f release-lane=v2-rc
```

Review the proposed versions and the changelog output for the stable lane,
when selected. If the requested task is to prepare the release PR, rerun with
`dry-run=false`; do not ask again for that authorization. Do not dispatch `mode=publish` as part of bump preparation.
Report the workflow run and resulting PR.
