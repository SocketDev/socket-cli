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

## Slack CI notifications

The scan creation and diff report flows can send an opt-in Slack summary after
they evaluate the report. Store the webhook URL in your CI secret store and
expose the JSON configuration only to trusted jobs:

```sh
export SOCKET_SLACK_CONFIG_JSON='{"url":"https://hooks.slack.com/services/..."}'
export SOCKET_SLACK_LEVELS='block,warn'
socket scan create --report
```

For multiple destinations, use named URLs and configure each destination's
filters:

```json
{
  "url": [
    {"name":"security","url":"https://hooks.slack.com/services/..."}
  ],
  "url_configs": {
    "security": {
      "repos": ["api"],
      "alert_types": ["cve"],
      "severities": ["critical", "high"]
    }
  }
}
```

`alert_types` takes precedence over `severities`, matching the Python CLI.
Delivery errors are reported as warnings and do not change the scan decision.
Existing report viewing commands do not send notifications.

When the scan creation flow runs with `--reach`, Slack findings include the
matching reachability state and a bounded call trace for confirmed reachable
findings. Unknown or malformed facts are marked unclassified. Set
`reachability_alerts_only: true` on a destination to send only findings whose
facts confirm they are reachable.

Slack bot delivery is available when the job also supplies a bot token and
channel configuration. Create a Slack app with the `chat:write` bot token scope,
install it in the workspace, and invite it to each target channel. Keep the bot
token in CI secret storage:

```sh
export SOCKET_SLACK_BOT_TOKEN="$SLACK_BOT_TOKEN"
export SOCKET_SLACK_CONFIG_JSON='{"bot_configs":[{"name":"security","channels":["C0123456789"],"repos":["api"],"alert_types":["cve"]}]}'
socket scan create --report
```

The bot posts to Slack's `chat.postMessage` API. It checks both the HTTP status
and Slack's JSON `ok` response. Rate limits and API errors are reported without
printing the token or changing the scan decision.

## Jira CI tasks

The scan creation and diff report flows can create one Jira Task per report with
findings. Reruns for the same repository, branch, pull request, and commit
update the existing task. If CI cannot provide a commit SHA, reruns use the
stable repository, branch, and pull request identity instead. Store the API
token in your CI secret store and enable Jira only for trusted jobs:

```sh
export SOCKET_JIRA_ENABLED=true
# Set SOCKET_JIRA_CONFIG_JSON from your CI secret store.
socket scan create --report
```

Store a JSON value like this in `SOCKET_JIRA_CONFIG_JSON`:

```json
{"url":"https://example.atlassian.net","email":"bot@example.com","api_token":"<JIRA_API_TOKEN>","project":"SEC"}
```

`SOCKET_JIRA_CONFIG_JSON` requires an HTTPS Jira base URL, the Atlassian account
email, an API token, and a Jira project key. Notifications include the Socket
report link, package, alert, source, and manifest details. Jira lookup or
delivery failures are reported as warnings and do not change the scan result.

## Managed integrations and per-run notifications

Socket managed organization notifications track alert lifecycle events such as
alert creation, changes, and clearing. Managed Slack webhooks are sent
immediately, managed email is batched, and managed Jira creates tickets for
alert lifecycle changes. The CI notifications above instead summarize findings
from an individual CLI scan report: Slack can send that run to incoming webhooks
or bot channels, and Jira creates or updates one task for the repository,
branch, pull request, and commit.

These delivery paths can overlap. A default-branch CI scan may report a finding
that also causes a managed alert notification. Enable the per-run settings only
for CI jobs that need scan-level summaries, and configure the Jira and Slack
credentials in trusted CI secret storage. Managed notification settings remain
configured in Socket organization integrations.
