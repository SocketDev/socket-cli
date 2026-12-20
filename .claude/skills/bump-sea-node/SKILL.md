---
name: bump-sea-node
description: Updates the Node.js runtime that powers the native Socket CLI and its build jobs. Use this for a Node version change. Use bump-socket to prepare a Socket CLI release.
---

# Update the Node runtime

Run `/bump-sea-node <version>` from the repo root.

The native CLI packs the app and Node in one file. Node calls this a
single executable application (SEA). This skill updates Node in the app
and on its build runners. The app keeps its own version.

1. Read the Node version from `$ARGUMENTS`. Accept it with or without
   the first `v`. For “latest,” check the requested release line.
   Ask if the target is unclear.
2. [Check the release](references/release.md). Find the date, changes,
   and files for each system we ship to.
3. [Set the pin and test the build](references/build.md). Check the
   Node version inside the app and on the runner.
4. [Write the PR](references/pull-request.md) if asked. Share the results
   and any gaps in chat.

For a new version of Socket itself, use [bump-socket](../bump-socket/SKILL.md).
