---
name: make-override
description: Makes and tests an npm override for @socketregistry. Use it to add or port a package. To install one in an app, use socket optimize.
---

# Make an npm override

An override takes the place of an npm package. It must work the same way.

Run `/make-override <name>` or `/make-override <name>@<version>` from the repo
root. Read the name and exact version from `$ARGUMENTS`. Ask for the name
if it's missing. The version is optional.

1. **Check the name.** Use only npm registry names. For `@scope/name`, use
   `scope__name` as the folder name.
2. **Look for the folder** in `src/commands/optimize/packages/npm/`.
   For example, `/make-override hasown@2.0.2` finds `hasown`.
   If the folder exists, share its path. Stop unless asked to update it.
3. **[Check the original](references/upstream.md).** Use the given version
   or find the latest stable release. Stick to that version.
4. **[Make the package](references/patterns.md).** Match the public API.
   Keep it free of scripts and runtime dependencies.
5. **[Test the package](references/checks.md).** Fix each gap and run the
   failed checks again.

Report the version, files changed, test results, and any gaps.
The native CLI ships the files Git tracks. The npm CLI uses published
packages. Keep the work local. Leave publishing and changes to
`src/utils/registry-manifest.json` for a separate task.
