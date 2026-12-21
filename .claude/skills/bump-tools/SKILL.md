---
name: bump-tools
description: Picks the skill to update one or more tools that Socket CLI uses. Covers Node, Coana, Socket Patch, uv, cdxgen, and synp.
allowed-tools: Read, Edit, Write, Bash, Glob
---

# Bump Tools

1. Match each tool in `$ARGUMENTS` to its own version. If a version
   could go with more than one tool, ask which one it goes with.
2. [Find each tool](references/tools.md) and follow its skill.
   Pass each skill just the version for that tool.
3. Use one PR per tool unless asked to group them.

Use `/bump-tools node <version>` to update Node inside the native CLI.
To prep a Socket CLI release, use [bump-socket](../bump-socket/SKILL.md).
