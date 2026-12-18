# Check the Node release

The build puts Node and the CLI in one file. Node calls this a
single executable application (SEA).

1. Read the [build notes](../../../../src/sea/README.md).
   Check that the release has the SEA and virtual file system APIs we use.
2. Find `TARGETS` in `src/sea/build-sea.mts`. Find the Node archive for each
   target. Look for its name in `SHASUMS256.txt`. The build checks the
   hash before it uses the file.
3. Build and test on the target itself. Mark it as passed only if both
   steps work there.
