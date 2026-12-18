# `socket scan diff`

Compare two full scans:

```sh
socket scan diff <BASE_SCAN_ID> <HEAD_SCAN_ID> --json
```

Use `--json-format python-v1` for versioned JSON. Save it to a file in CI
with `--file`.

```sh
socket scan diff "$BASE_SCAN_ID" "$HEAD_SCAN_ID" --json-format python-v1 --file diff.json
```

This format implies JSON output and rules out `--markdown`.

The JSON object includes `schema_version`, `comparison_status`, `decision`,
`scan_failed`, scan and diff identifiers and URLs, alert lists, and direct
package changes under `new_packages`, `updated_packages`, `removed_packages`,
and `replaced_packages`. Package and alert identifiers retain the Socket IDs
and alert keys. Findings include fields such as
`pkg_type`, `pkg_name`, `pkg_version`, `pkg_id`, `key`, `type`, and `severity`.

`new_alerts` contains error and warning findings for changed packages. With
`--strict-blocking`, unchanged blocking findings are included there as well as
in `unchanged_alerts`; duplicate findings are collapsed by package, alert type,
and advisory ID. `removed_alerts` lists alerts from removed packages.

Completed comparisons use empty arrays when a category has no entries. Skipped
comparisons also use empty arrays, with `comparison_status: "skipped"` and
`decision: "not-evaluated"` to distinguish them from a clean comparison. Missing
required diff fields produce `comparison_status: "incomplete"`,
`decision: "unknown"`, and `incomplete_fields`; API errors use the same status
with an `error` object. Unknown scalar package metadata and unavailable IDs or
URLs are `null`. Treat the comparison as passing only when `comparison_status`
is `complete` and `decision` is `pass`.

## Save report files in CI

Save the comparison JSON, a summary, a report link, and an SBOM in a fresh
output directory.

```sh
socket scan diff "$BASE_SCAN_ID" "$HEAD_SCAN_ID" \
  --json-format python-v1 --file diff.json --save-report
```

`diff.json` and `socket-report.json` contain the same Python-compatible JSON.
The command writes the report files for both clean and blocking comparisons.
A blocking finding still makes the command exit nonzero.

| File | Contents | Choose another path |
| --- | --- | --- |
| `socket-report.json` | Versioned comparison JSON | `--json-file` |
| `socket-summary.txt` | Decision and findings as plain text | `--summary-file` |
| `socket-report-link.txt` | The scan URL, or the diff URL if only that link is available | `--report-link-file` |
| `socket-sbom.json` | CycloneDX export of the head scan | `--sbom-file` |

Use a path flag on its own to save just that file. The SBOM export requires
`report:read`. A comparison without a report URL produces no link file. If the
comparison fails or is incomplete and has no head scan ID, `--save-report`
still saves the JSON and summary. An SBOM-only request needs a head scan ID. Existing files are preserved.

## Export SARIF

Use `--sarif` to emit a SARIF 2.1.0 report for changed-package findings. The
report goes to stdout by default. Use `--file <path>` to save it or `--file -`
to force stdout. `--strict-blocking` also includes unchanged blocking findings.
Each manifest location gets its own result so code scanning can show the
finding in each file. Incomplete comparisons keep the available findings and
mark the SARIF run unsuccessful.

```sh
socket scan diff <BASE_SCAN_ID> <HEAD_SCAN_ID> --sarif --file results.sarif
```

Use `--sarif-reachability reachable` to show only findings your code can reach.
Use a new path when you save a filtered report.
The check still uses all findings to set its exit code.

```sh
socket scan diff BASE HEAD --sarif --sarif-reachability reachable --reach-facts reports/web.facts.json
```

Without `--reach-facts`, Socket looks for `.socket.facts.json`. If it is
missing, Socket warns you and shows blocking findings in the report.

## Save the Socket legal bundle

Use `--legal` to save the standard Socket compliance bundle alongside the
comparison. It includes the report JSON, summary, report link, CycloneDX SBOM,
and a package-keyed license inventory enriched with Socket license details and
attribution:

```sh
socket scan diff "$BASE_SCAN_ID" "$HEAD_SCAN_ID" --legal
```

The defaults are `socket-report.json`, `socket-summary.txt`,
`socket-report-link.txt`, `socket-sbom.json`, and `socket-license.json`. Use
`--json-file`, `--summary-file`, `--report-link-file`, `--sbom-file`, and
`--license-file` to choose explicit paths. The license inventory comes from the
head scan and Socket's package license metadata; the SBOM comes from Socket's
CycloneDX export. A failed export prevents the bundle from being written.

Use `--legal-format fossa` for a job that reads FOSSA files. It writes
`fossa-analyze.json` (project and issues), `fossa-test.txt` (summary),
`fossa-link.txt` (report URL when available), and `fossa-sbom.json` (direct and
transitive dependencies with license attribution). Override these paths with
`--json-file`, `--summary-file`, `--report-link-file`, and `--license-file`.
The analysis includes current and unchanged findings. A partial comparison
fails so it cannot produce a clean-looking FOSSA report.
