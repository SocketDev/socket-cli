# Build a screen with shared parts

Start with the task you want to try. For a prompt, see how the
[login page](../../../../scripts/refresh/header/login-preview.mts) and
[its script](../../../../scripts/refresh/header/login-preview.mjs) show a choice,
open a test tab, and send the result back. For a table, see how the
[report page](../../../../scripts/refresh/header/report-preview.mjs) gets real CLI
output from test data.

## Find the code

| Task | Use |
| --- | --- |
| Draw the window, logo, title, and footer | [commandView and bundleHeaderClient](../../../../scripts/refresh/header/help-preview.mts) |
| Resize the window, animate the logo, quit, and reopen | [mountCommandPreview](../../../../scripts/refresh/header/preview-size.mjs) |
| Draw and run a keyboard choice | [previewChoices markup](../../../../scripts/refresh/header/help-preview.mts) and [mountPreviewChoices](../../../../scripts/refresh/header/preview-choices.mjs) |
| Show shortcut labels | [Shared shortcut groups](../../../../src/utils/terminal/help/shortcuts.mts) and [mountPreviewLegend](../../../../scripts/refresh/header/preview-legend.mjs) |
| Style hover, selection, and focus | [Shared preview CSS](../../../../scripts/refresh/header/help-preview.css) and the [terminal palette](../../../../src/utils/terminal/help/palette.mts) |
| Build and list a page | [Editor build](../../../../scripts/refresh/header/editor.mts) and [reportPage](../../../../scripts/refresh/header/serve-editor.mts) |

## Match the CLI

Add the command to [the list of screens](../../../../scripts/refresh/header/preview-sections.mts).
For each build, put each part in one group. Use `matched` for parts
you test against the CLI. Use `proposed` for a new idea. Use
`previewOnly` for tools like a fake sign-in page. All pages share
the mockup menu, reset, theme, and version buttons.

Use the [design guide](../../../../docs/cli-design.md) to pick the mark and
space for each row. Use the shared colors. On hover, the text and edge
of a button turn mint. A key press and a click use the same fill.

Show just the keys that work on this screen. Use the shared groups
to keep the words, gaps, and order in sync. Show `q/esc Quit` when both
keys quit. In a detail view, `esc` goes back and `q` quits.

Use the same page for both builds. For v1, pass the npm text or a
saved terminal view to `commandView` as `npmOutput`. For v2, put the
native screen in `body`. If both use one prompt, share the steps as
login does. Keep the same choice when the user switches builds.

Use the same [scan steps](../../../../src/utils/terminal/scan-setup.mts),
[choice rules](../../../../src/utils/terminal/choices.mts), and
[table widths](../../../../src/utils/terminal/report-columns.mts) in both places.

## Run the preview

Use Node 26 to get reports from the native CLI. From the repo root,
build the pages and start the server.

~~~sh
pnpm run logo:edit
pnpm run logo:serve
~~~

Open the link Portless prints. Find your page in the top left menu.
If you added a new route, restart the server to see it.

## Check the screen

Run the checks from the repo root. Use [the terminal tests](../../../../test/lib/termless/tui-snapshots.mts)
to run both builds with the same keys. Check the text and any saved file.
For a visual match, compare [one section](../../../../test/lib/termless/preview-pixels.mts)
at a time in both themes.

Check that the keys in the footer
do what they say. Switch from v2 to v1 and back. Reload the page in
v1, then switch to v2 and try the keys again. Check v1 against the npm
CLI and v2 against the native app. Use the same sample data for each
test and its preview.

~~~sh
pnpm test:unit test/unit/src/utils/terminal/help/shortcuts.test.mts
pnpm exec vitest run --config .config/vitest.terminal.config.mts test/e2e/tui.npm.test.mts
pnpm run test:sea test/integration/src/commands/tui.native.test.mts
node --env-file=.env.test node_modules/vitest/vitest.mjs run \
  --config .config/vitest.assets.config.mts \
  test/unit/scripts/assets/login-preview.test.mts \
  test/unit/scripts/assets/report-preview.test.mts \
  test/unit/scripts/assets/scan-setup-preview.test.mts
~~~

See the [preview guide](../../../../dev/README.md#build-and-preview) for more tools.
See [Claude Code skills](https://code.claude.com/docs/en/skills) for the file format.
