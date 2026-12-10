# Save legal and compliance reports

Choose the report format your CI job needs. Pass the base scan first and run
in a fresh directory.

| What the next step reads | Command |
| --- | --- |
| A Socket report, CycloneDX SBOM, and package licenses | `socket scan diff "$BASE_SCAN_ID" "$HEAD_SCAN_ID" --legal` |
| FOSSA analyze and attribution files | `socket scan diff "$BASE_SCAN_ID" "$HEAD_SCAN_ID" --legal-format fossa` |

| Contents | Socket filename | FOSSA filename |
| --- | --- | --- |
| Analysis in JSON | `socket-report.json` | `fossa-analyze.json` |
| Summary text | `socket-summary.txt` | `fossa-test.txt` |
| Report URL | `socket-report-link.txt` | `fossa-link.txt` |
| Package licenses and attribution | `socket-license.json` | `fossa-sbom.json` |
| CycloneDX SBOM for the head scan | `socket-sbom.json` | |

The Socket report shows changes between scans. The FOSSA analysis includes
new and existing findings. Its summary lists warnings and blocking findings.
Both license files cover the dependencies in the head scan.
