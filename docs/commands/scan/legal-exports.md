# Save legal and compliance reports

If your CI job uses the Socket Python CLI to make legal reports, choose the
Socket CLI export that matches the next step in your job. Pass the base scan
first and the head scan second. Run in a fresh directory so files from earlier
scans cannot be mistaken for current results.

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

The comparison describes what changed. The license inventory and attribution
report cover dependencies in the head scan, including packages that were
already present. The FOSSA export writes local files for your CI job to consume.
