# Build Socket CLI

## What ships

| | npm v1 | Native v2 RC |
| --- | --- | --- |
| Build | `pnpm run build:dist` | `pnpm run build:sea` |
| Output | JS in `dist/` | One app in `build/sea/` |
| Node | Uses the host's Node | Includes its own Node |
| Help | Prints text | Opens a menu in a terminal |
| Firewall | Needs `sfw` for shell aliases | Includes Free and Enterprise |

SEA means single executable application. You can get it from npm too.
The v2 launcher picks the app for your OS and CPU. Both builds print
plain text when you pipe help.

Use [isSeaBuild()](../src/build-target.mts) to pick code at build time.
Use [isSea()](../src/sea/runtime.mts) to read files in a running SEA.
The two builds have their own versions under `socket.publish` in
`package.json`. See [how to release](../src/sea/README.md).

### Inside the native app

| File or tool | Job |
| --- | --- |
| Node | Runs Socket and provides a Node tool for Coana. |
| OpenTUI library | Draws the menu and reads keys and mouse clicks. |
| Socket Patch | Applies fixes with `socket patch`. |
| `sfw-free` and `sfw` | Check package installs. |
| `uv` | Reads Python project data for scans. |
| cdxgen and Synp | JS tools that list packages from lockfiles. |

The build writes a manifest next to the app. Check it for the exact
versions and hashes. Socket downloads Coana on first use. Coana fetches its own
tools as needed. Python, Java, .NET and package managers run from your system.

### Run Socket Firewall

Run `socket npm -- --version` to pass `--version` to npm. Socket uses
`sfw` on PATH first. If none is there, it picks a built-in copy.

- No key? Use Free.
- Set `SOCKET_API_TOKEN` or `SOCKET_API_KEY` to use Enterprise.

Socket checks the file hash, writes one copy to a private temp folder,
runs it and cleans up. It does not install a global tool.
`socket sfw on` adds Bash or Zsh aliases for npm and npx. Open a new
shell to use them. Run `socket sfw off` to remove them.

To bump both editions, run `node scripts/refresh/firewall.mts 1.16.1`
with the new version. Review [the pins](../scripts/sea/stage/sfw-pins.json).
CI and the SEA build share them. Rebuild on the target OS and CPU.

## Native help

See the [CLI design guide](../docs/cli-design.md) for row markers, spacing,
and how to show hover, focus, and selection.

See [Terminal performance](../docs/perf/README.md) for file sizes, frame rates
and the cost of each draw. The [first sweep image table](../docs/perf/README.md#first-sweep-image-size)
shows how much the CLI sends and how much the terminal unpacks at each rate.

Run `socket --help` in a terminal to browse commands. Use the arrow keys
to move, Return to open details, and Q to quit. Piped help stays printable.

### Build and preview

Run these from the repo root with the repo's development Node and pnpm.

| Command | What it does |
| --- | --- |
| `pnpm run logo:serve` | Serve all previews with Portless. |
| `pnpm run logo:edit` | Build standalone HTML in `build/designer` and `build/preview/command`. |
| `pnpm run snapshots:header-gleam` | Rebuild the art, timing data, masks and cached highlights. |
| `pnpm run snapshots:header-gleam --check` | Fail if generated art is stale. |
| `pnpm run build:sea` | Build the native executable in `build/sea`. |

Open [Socket CLI](https://socket-cli.localhost) and click the menu at the top left.

- **Designers** let you edit the art. Pick [Header](https://socket-cli.localhost/designer/header.html).
- **Mockups** show what the CLI prints. Pick [`socket --help`](https://socket-cli.localhost/preview/command/help.html).

  Try [`socket login`](https://socket-cli.localhost/preview/command/login.html)
  to see the sign-in choices and a sample browser approval.
  To add a command preview, follow the [mockup skill](../.claude/skills/create-cli-mockup/SKILL.md).

Click **ver¹** or **ver²** next to the theme button to switch between **v1** (npm)
and **v2** (native). The v1 view shows the four-line text header npm
uses when it can't draw the full logo. Your pick follows
you to the next mockup and syncs across open tabs. In login, use ↑ and ↓
to pick access and Enter to open the test page. Switch versions to compare the same sign-in.

Try [`socket scan setup`](https://socket-cli.localhost/preview/command/scan/setup.html)
to set defaults for a local scan or a GitHub scan. In v2, pick a scan
and press **Begin**. The mockup also lets you go **Back** and read the
changes to `socket.json`. It never writes a file or runs a scan.
See [which parts match each build](../scripts/refresh/header/preview-sections.mts).

Node 26 adds three mockups with sample data from OpenTUI.
Try [`socket analytics`](https://socket-cli.localhost/preview/command/analytics.html),
[`socket audit-log`](https://socket-cli.localhost/preview/command/audit-log.html), or
[`socket threat-feed`](https://socket-cli.localhost/preview/command/threat-feed.html).
In v1, these three pages show snapshots from the npm CLI. In v2,
click **Top alert types** to show or hide more alerts. Use + or - to zoom.
In a table, use ↑ and ↓ to move. Press Enter to see all the details.
Press Esc to go back.

Click a column name to sort. Drag its edge to resize it, or double-click
the edge to fit the text. Drag the bar next to the details to give them
more room. In Threat Feed, click a name or link that ends in **…**
to see it all. Click again to fold it up.

Click the command in the header to copy it. Click **csv 💾** to save a report.
You can also press Command+S on Mac or Ctrl+S elsewhere. Pick a new name
and folder. Browsers without a file picker use the download folder.

Mockups start at 132 columns or less to fit the window. Drag an edge to
resize one. Each page saves its size. Tables also save the sort order,
column widths, and split. Use the reset button to clear that page's layout.

A second Socket process opens the system dialog with Node 27 FFI.
It uses AppKit on Mac, the common file dialog on Windows, and GTK 3 on Linux.
Closing the dialog returns the path or an empty result if you cancel.

### Save the art

The CLI logo repeats every five seconds. In **Details → Terminal traffic**,
look for **Draft only**. You can still save the draft. Before you build,
set each moving part’s particle speed to **80%**. Keep the gleam on a
moving part and set its full sweep to **1.5 to 2.5 seconds**. The rest
fills the gap. This lets the terminal reuse the light on each pass.

1. Edit the live SVG. Save a draft in `build/header-designs`. Run
   `pnpm run snapshots:header-gleam --config path/to/design.json`
   with the path shown. This updates the
   [design](../scripts/refresh/header/design.json).
2. [The generator](../scripts/refresh/header/gleam.mts) draws the frames.
   It packs the pixels in `sprites.generated.png`. The small JSON file
   holds frame times, crop points, the still logo and light masks.
   A mask tells the gleam which pixels to light. The same command writes
   the Unicode block fallback and its motion data. Set light colors in
   the designer’s `logo-motion-style` block to update both versions.
   The generator groups the light strips for each rate in
   `highlights.generated.bin`. The CLI reads just the group it needs.
3. Run `pnpm run logo:edit` to build the previews. Help and the designer share
   [one sample header](../scripts/refresh/header/help-meta.html) and the
   SEA version. Only the designer edits the art. The help mockup plays
   the saved frames. Click the shield in Preview to switch from the image
   to Unicode blocks, then to the [compact header](https://socket-cli.localhost/designer/header.html#compact).
4. Run `pnpm run build:sea`. On Apple silicon, try
   `./build/sea/socket-darwin-arm64 --help`.

### Where to make changes

- [Panel](../src/sea/help/panel.mts) handles navigation and selection.
  [Command rows](../src/sea/help/commands.mts) render the list and details.
- Keep OpenTUI imports in [native help](../src/sea/help/). Share layout,
  colors and shortcuts with the preview in [terminal help](../src/utils/terminal/help/).
- [Session](../src/utils/terminal/session.mts) reads the environment once.
  [Appearance](../src/utils/terminal/appearance.mts) checks the local Mac
  theme until the terminal sends a theme change.

### OpenTUI and Kitty

OpenTUI draws the text and borders. The Kitty image protocol lets the
CLI place the logo and rounded bars over the right cells.
OpenTUI draws first. Keep the update open until the last image is in
place. End the update on exit or if a frame drops.

<details>
<summary>How a frame reaches iTerm2</summary>


[The generator](../scripts/refresh/header/gleam.mts) puts the 60 Hz frames
first and the extra frames below them. Rolldown ships the PNG next to
the bundle. The CLI opens it only when motion starts. At 60 Hz it joins
the shorter PNG header and tail to the shared bytes. The offline preview
uses the same range in Base64. Each rate uses one image ID for the sheet.

Each gleam tile spans only the cells it lights. Its offset puts it back
in place without stretching it. When a strip crosses a gap, the CLI
clears the last highlight once. The shield loop starts on a new
row so its tiles stay aligned for PNG compression.
When the letters stay still, the loop stores only the moving shield.
The CLI and browser use the same [frame schedule](../src/utils/terminal/header/art.mts).

1. [The native header](../src/sea/help/header.mts) shows a still logo while help opens.
   On local macOS, [cadence detection](../src/utils/terminal/header/cadence.mts)
   checks display rates, power and iTerm settings. The ceiling is 120 fps.
   SSH skips those probes and uses 60 fps.
2. Give the menu 32 ms to paint while the probes run. Once the rate is
   known, send one sheet with Kitty `a=t`. On local macOS with iTerm2
   3.7.10 or later, `t=s` sends the name of a private shared memory object.
   iTerm opens it and unlinks the name. The CLI releases its mapping and
   file descriptor before sending the name. If shared memory is unavailable,
   help uses a private temporary PNG (`t=t`). A rejection or no reply
   within 500 ms falls back to direct chunks (`t=d`), as do SSH sessions,
   multiplexers and older terminals. Direct transfer takes 1.98 MB at
   60 Hz and 3.93 MB at 120 Hz.

   Inline commands own stdin. The spinner sends a silent request (`q=2`)
   up to 160 ms before motion and checks whether iTerm removed the name.
   If the name is still present or preload was skipped, send direct chunks.
   A pending display probe needs all frames in case it reports 120 Hz.

   All frame rates share the same masks. We keep a mask for each frame
   the light can reach. The dots still move while the light rests, but
   those frames need no masks. We pack up to 75 frames per block.
   Each block starts with a full mask. A bitmap marks the pixels that
   move. For those pixels, store the change
   in brightness step. A steady fade then becomes a run of zeros.
   The CLI copies the first mask into each frame and updates only the
   marked pixels. It releases the block and scratch pixels after the sweep.
3. Start the animation clock when the write finishes. Each tick chooses
   a crop by elapsed time. Kitty `a=p` displays it by image ID. Slow writes
   can skip frames. The clock keeps moving.
4. [The renderer](../src/utils/terminal/header/render.mts) sends one image
   of light strips for the chosen rate. The saved logo repeats every five
   seconds. The same dots light up each time, so we reuse the strips by ID.
   We keep them through a resize and free them on exit. If a strip is
   missing, we draw it live. [The timing rule](../docs/perf/README.md#replay-the-light-every-five-seconds)
   keeps separate clocks for designs with different particle speeds.
   Each bar keeps its last two sizes so you can move past a long command
   and back without sending the short bar again.
5. The CLI uses Brotli for masks. The mockup uses gzip so the browser
   can read them. Both use the same mask reader and strip painter.
   The mockup starts with the compact sheet and
   switches to the full sheet after measuring a faster display. It skips
   painting during resize without restarting the sweep.

On local macOS, hovering over the command checks the Command and Control
flags every 32 ms. This lets iTerm show the dotted underline without a
mouse move. The check stops on pointer exit, blur, or shutdown. A terminal
that sends modifier key events takes over for the rest of the session.

</details>

### Resize and image recovery

The [shared settings](../src/utils/terminal/help/resize.mts) set a 64-column
layout floor and a 256 ms pause. Narrower windows show part of the layout.
The mockup keeps the dimensions visible until the repaint.

[Resize handling](../src/sea/help/resize.mts) hides the panel once, then restarts
the timer on each size change. Terminals give us no mouse-up event for a
window drag. Restore the panel when the timer expires and OpenTUI agrees
with the terminal size. A drag back to the original size can skip the
renderer resize event.

In iTerm2 3.7.10 a full erase (`CSI 2 J`) frees unplaced images. Animated
help erases rows with `CSI 2 K` and removes sheet placements with lowercase
`d=i`. Uppercase `d=I` frees image data, so use it for discarded layers
and on exit. Keep the sheet ID alive across a drag.

The first sheet placement on redraw uses `q=1` for errors only. Normal
animation uses `q=2` for silence. If iTerm replies on stdin with `ENOENT`
for this sheet and placement 1, upload it again and request a repaint.
Allow one retry per resize. Ignore other IDs and duplicate errors.

### Test changes

- `pnpm run test:unit test/unit/src/sea/help test/unit/src/utils/terminal test/unit/scripts/refresh/header`
  runs the OpenTUI tests, image checks and preview tests. Use a Node build
  with `node:ffi` for the OpenTUI cases.
- `pnpm run test:sea test/integration/src/commands/tui.native.test.mts`
  builds the native CLI when needed and runs it under Termless.
  Termless also checks that the header recovers when a logo image goes missing.
- On macOS, Chrome draws the mockup and the CLI output on the same grid.
  We check Help, Analytics, Audit Log, and Threat Feed in both themes.
  One changed pixel in a checked panel fails the test.
  Compare the `-mockup.png` and `-native.png` files in
  `build/native-test-artifacts/`. The error gives the first spot to check.
- In iTerm, expand a command, drag below 64 columns and widen again.
  Check that the logo and selection return together, the command stays
  open and Q leaves no header behind. Repeat in light and dark mode.
