---
name: bump-socket
description: Prepares a Socket CLI release PR. Use it for stable, native, or both. It does not publish packages.
---

# Prepare a Socket CLI release

1. Read `$ARGUMENTS`. Ask which release to prep if the choice is unclear.
2. [Pick the release](references/release-lanes.md). Set `LANE` to
   `paired`, `v1.x`, or `v2-rc`. Let the workflow set the versions
   and changelog headings.
3. Run a preview first. This prints the plan without opening a PR.

```sh
gh workflow run publish-npm.yml --ref v1.x \
  -f mode=release-pr -f dry-run=true -f release-lane="$LANE"
```

4. Check the versions in the run log. For a stable release, check
   the changelog too.
5. If asked to open the PR, run the same command with `dry-run=false`.
   Keep `mode=release-pr`. Never run `mode=publish` in this skill.

Share the run link and the PR link if one exists.
