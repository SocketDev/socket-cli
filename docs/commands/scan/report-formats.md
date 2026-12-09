# Scan reports in CI

| Report | Command |
| --- | --- |
| Package and alert changes between two scans | [`socket scan diff`](../scan-diff.md) with `--json-format python-v1` |
| Package and alert changes for the current pull request | [`socket ci`](../ci.md) with `--json-format python-v1` |
| GitLab Dependency Scanning report for one scan | [`socket scan report`](report.md) with `--enable-gitlab-security` |

## Save a scan comparison

Pass the base scan first.

```sh
socket scan diff "$BASE_SCAN_ID" "$HEAD_SCAN_ID" --json-format python-v1 --file diff.json
```

A skipped comparison can have empty alert lists. Treat the comparison as
passing only when `comparison_status` is `complete` and `decision` is `pass`.

## Publish a GitLab report

```sh
socket scan report "$HEAD_SCAN_ID" --enable-gitlab-security
```

Publish `gl-dependency-scanning-report.json` under
`artifacts.reports.dependency_scanning` in your [GitLab CI job](report.md).
