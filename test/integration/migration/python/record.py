"""Run the Python CLI against a fake SDK. Keep all files in a temp dir.

Python still uploads a full scan for a source-only change. Socket CLI can
skip that upload, so only Python saves a link in the skip case.
"""

import json
import os
import sys
from contextlib import chdir
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch


def record(name, bucket=None, strict=False):
    from socketdev.fullscans import FullScanMetadata
    from socketsecurity import socketcli

    Path("package.json").write_text("{}")
    Path("index.js").write_text("export default 1\n")
    changed = ["index.js" if name == "skip" else "package.json"]
    args = [
        "socketcli", "--api-token", "offline", "--files", json.dumps(changed),
        "--json-file", "report.json", "--report-link-file", "link.txt",
    ]
    if name != "skip":
        args += ["--base-scan-id", "base"]
    if strict:
        args += ["--strict-blocking"]

    sdk = Mock()
    sdk.org.get.return_value = {"organizations": {"org": {"slug": "team"}}}
    sdk.report.supported.return_value = {
        "npm": {"manifest": {"pattern": "package.json"}}
    }
    sdk.fullscans.post.return_value = Mock(
        success=True, data=FullScanMetadata("head", "", "", "org", "repo", "main", "")
    )
    sdk.diffscans.create_from_ids.return_value = {"diff_scan": {"id": "diff"}}
    groups = {
        key: [] for key in ("added", "removed", "unchanged", "replaced", "updated")
    }
    if bucket:
        groups[bucket].append({
            "type": "npm", "name": "example", "version": "1.0.0", "id": "pkg",
            "diffType": bucket, "licenseDetails": [], "alerts": [{
                "type": "criticalCVE", "key": "existing", "action": "error",
                "category": "vulnerability", "severity": "critical",
            }],
        })
    sdk.diffscans.get.return_value = {
        "diff_scan": {"incomplete": name == "incomplete", "artifacts": groups}
    }
    with (
        patch.object(sys, "argv", args),
        patch.object(socketcli, "build_socket_sdk", return_value=sdk),
        patch.object(socketcli, "StreamingLogs"),
    ):
        try:
            socketcli.cli()
        except SystemExit as result:
            code = result.code

    sdk.fullscans.post.assert_called_once()
    upload = sdk.fullscans.post.call_args.args[0]
    diff = sdk.diffscans.create_from_ids.call_args
    report, link = Path("report.json"), Path("link.txt")
    # A missing report must never look like a clean scan.
    payload = None if name == "incomplete" else json.loads(report.read_text())
    if name == "incomplete":
        assert not report.exists()
    expected = {
        "files": sorted(str(Path(f)) for f in upload),
        "base": diff.args[1]["before"] if diff else None,
        "alerts": [alert["key"] for alert in payload["new_alerts"]] if payload else [],
        "failed": payload["scan_failed"] if payload else None,
        "code": code,
        "link": link.read_text().strip() if link.exists() else None,
    }
    return dict(name=name, bucket=bucket, strict=strict, expected=expected)


def main():
    from socketsecurity import __version__

    inputs = [
        ("pass", "unchanged"), ("block", "added"), ("strict", "unchanged", True),
        ("updated", "updated"), ("removed", "removed"),
        ("skip",), ("incomplete",),
    ]
    cases = []
    for case in inputs:
        with TemporaryDirectory() as root, chdir(root):
            # Git may write a safe.directory entry. Isolate its config too.
            os.environ["HOME"] = root
            cases.append(record(*case))
    data = {"version": __version__, "cases": cases}
    output = Path(__file__).with_name("cases.json")
    return output, data


if __name__ == "__main__":
    env = {"PATH": os.environ["PATH"], "PYTHON_DOTENV_DISABLED": "1"}
    offline = AssertionError("Network access during fixture capture")
    with (
        patch.dict(os.environ, env, clear=True),
        patch("socket.getaddrinfo", side_effect=offline) as dns,
        patch("socket.socket.connect", side_effect=offline) as connect,
    ):
        output, data = main()
        dns.assert_not_called()
        connect.assert_not_called()
    output.write_text(json.dumps(data, indent=2) + "\n")
