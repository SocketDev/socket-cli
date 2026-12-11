---
name: bump-coana
description: Prepare a Socket CLI PR for a Coana release using its JSON manifest. Use when updating the default Coana version for reachability analysis.
allowed-tools: Read, Bash, Glob
user-invocable: true
---

# Bump Coana

Check for an open `coana-<version>` PR first. Use it if one exists.

For a manual bump, read the [release steps](references/pin-and-snapshots.md).
Run `pnpm run bump:coana <manifest.json>` from the Socket CLI checkout. The
command updates the Coana pin in `package.json`, the changelog, and help
snapshots. Socket CLI maintains the cache helper separately.
