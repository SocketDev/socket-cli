# Check the uv files

1. Get the release from the repo named in `scripts/sea/stage/uv-pins.json`.
   Set `version`. The code in `scripts/paths/uv.mts` builds the URLs from it.
2. For each entry in `targets`, check the archive name and the path to
   the tool inside it. Set `sha256` from that archive. Never guess a
   hash or copy one from a different target.
3. Get the files in `licenseFiles` from the same release tag.
   Check the SHA-256 hash of each file.
4. Check the [build notes](../../../../src/sea/README.md).
   A new target needs a matching release file and a working build.

The build checks the archive and runs `uv --version`.
In the manifest, `archiveSha256` is the hash of the download.
Check `sha256` against the tool itself. The CLI checks that hash
before it runs its copy.
