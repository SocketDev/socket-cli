# `socket scan report`

Generate a report for a completed Socket scan. The command can also write a
GitLab Dependency Scanning report for GitLab's Security Dashboard:

```sh
socket scan report "$SOCKET_SCAN_ID" --enable-gitlab-security
```

This writes `gl-dependency-scanning-report.json` in the current directory.
Choose another destination with `--gitlab-security-file`:

```sh
socket scan report "$SOCKET_SCAN_ID" \
  --enable-gitlab-security \
  --gitlab-security-file reports/dependency-scanning.json
```

Add the report to the `dependency_scanning` CI artifact so GitLab can ingest it:

```yaml
socket-dependency-scan:
  script:
    - socket scan report "$SOCKET_SCAN_ID" --enable-gitlab-security
  artifacts:
    reports:
      dependency_scanning: gl-dependency-scanning-report.json
    paths:
      - gl-dependency-scanning-report.json
```

The report uses GitLab Dependency Scanning schema version `15.0.0`. Findings
are generated from the scan's package and alert data before CLI report folding
or policy-level filtering is applied.
