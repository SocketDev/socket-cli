# Submitted scan files

`socket scan create --save-submitted-files-list <path>` writes a JSON file after Socket creates the scan. The file contains one sorted, unique `files` array with the paths of the finalized upload inputs, including generated SBOMs and facts files.

Paths inside the scan root are relative to that root and use `/` separators. Generated inputs outside the root are represented by their filename. The output contains no file contents, timestamps, or absolute local paths. The command does not write the list if input collection or scan upload fails. An existing destination is left untouched and reported as an output error.

To keep a copy of those files, use `--save-manifest-tar <path>`. It creates a gzip compressed tar archive with the same relative member paths and file contents. The archive is written only after scan upload succeeds. Existing destinations are preserved, and a failed archive write is reported as an infrastructure error.

```json
{
  "files": [
    "package-lock.json",
    "packages/api/bom.cdx.json"
  ]
}
```

Use the file in CI to inspect which dependency manifests Socket received:

```sh
socket scan create \
  --save-submitted-files-list submitted-files.json \
  --save-manifest-tar submitted-manifests.tar.gz
```
