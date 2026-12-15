---
name: bump-coana
description: Prepare a Socket CLI PR for a Coana release using its JSON manifest. Use when updating the default Coana version for reachability analysis.
allowed-tools: Read, Bash, Glob
user-invocable: true
---

# Bump Coana

Check for an open `coana-<version>` PR first. Use it if one exists.

Follow the [release steps](references/pin-and-snapshots.md).
Use the full `manifest.json`. The bump saves the pin and any cache rules.
It also updates the changelog and help snapshots.
