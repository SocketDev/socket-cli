---
name: bump-coana
description: Sets the default Coana version. Use it to bring a new Coana release to Socket CLI.
allowed-tools: Read, Bash, Glob
---

# Update Coana

1. Read the release version from `$ARGUMENTS`. Ask if it's missing.
2. Look for an open PR from `coana-<version>`. If one exists, use it.
3. If there is no PR, [use the release file](references/pin-and-snapshots.md).
   Check the version, changelog, and help screens.
