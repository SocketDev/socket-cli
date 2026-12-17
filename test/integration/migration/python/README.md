# Compare CI jobs

Run both CLIs on a pass, a new block, a strict block, an updated package, a
removed package, a source-only change, and a partial result. Both use a fake API.
No live key is needed.

The Python CLI sends a full scan for a source-only change. Socket CLI
checks Git and skips that upload. Both exit 0. Only Python saves a link.
For a partial result, both exit 3. Socket CLI also saves a JSON file
that says the check did not finish. For a removed package, Socket CLI keeps the
removed alert in a separate list. Both exit 0.

## Refresh the cases

Use the Python CLI checkout and its locked dependencies. Set `PY_CLI` to
its path. Run these from the Socket CLI root.

```sh
uv run --project "$PY_CLI" --frozen python test/integration/migration/python/record.py
pnpm exec biome format --write test/integration/migration/python/cases.json
pnpm build:dist:src
pnpm test:integration --use-built-dist migration/python-cli.integration.test.mts
```

Check the Python version and each change in `cases.json`. The test checks
the files sent, base scan, alert keys, saved report, link, and exit code.
