# Export reachability findings as SARIF

Run `socket scan reach` to generate a fresh `.socket.facts.json`. Then convert
that file to SARIF 2.1.0 for a code scanning tool. The conversion runs offline.

```sh
socket scan reach
socket scan reach-sarif .socket.facts.json --file reports/full-scan.sarif
```

The Python CLI calls this `--sarif-scope full`. Socket CLI reads the facts from
the full scan, including packages that did not change. Omit the filename to read
`.socket.facts.json` in the current directory. Omit `--file` to print the report.
When writing to a file, choose a new path.

- `--sarif-grouping instance` writes a result per package version, advisory, and
  manifest. This is the default. Use `alert` to group versions and manifests for
  the same package and advisory.
- `--sarif-reachability all` includes every applicable finding. Choose
  `reachable` for confirmed findings, `potentially` for uncertain findings, or
  `reachable-or-potentially` for both.

A valid file with no selected findings produces an empty report. Missing or
malformed facts cause the command to exit with an error.

If the facts file is missing or broken, check the path or run
`socket scan reach` to make a new file. Then try the export again.
