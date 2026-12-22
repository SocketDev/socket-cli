# Write the PR

Use one signed commit on a branch based on `v1.x`. For a routine bump,
commit the Node version, all eight hashes, and the marked line in the build guide.
Add a changelog note if the change affects users. Leave Socket's release number alone.

Use a title like `build(sea): update the Node runtime to v<version>`.
If the tag includes `alpha`, the title already says so.

- Lead with what changes for people who use or build Socket.
- Give the release date and link the version to the Node release notes.
- Pick the changes that matter to Socket. Link to the source for each.
  Use short sentences. Explain terms like FFI the first time.
  Say when a change only applies to one system or mode.
- Keep Node's changes and Socket's changes clear. A faster Node call alone
  does not prove that Socket runs faster.
- Explain that the pin sets Node inside the app and on the build runners.
  The npm CLI still uses the user's copy of Node.

If you list skills, sort them by command name. Keep test results in chat.
Open or update the PR when asked.
