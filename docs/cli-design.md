# Socket CLI design guide

## Row markers

Choose the marker by what the row does. A list can hold commands, answers,
or records. Each calls for a different cue.

| What can I do here? | Marker | Example |
| --- | --- | --- |
| Show or hide content directly below this row | `▶` closed, `▼` open | A help section, a command’s flags, or **Top alert types** |
| Pick one answer to a prompt | `❯` beside the chosen answer | Access level |
| Browse records in a list or table | `•` beside the current record | An audit event or threat |
| Run an action | No row marker | **Continue in browser** or **Cancel** |

**The key question is where the details appear.** A help command pushes
the next row down when it opens. Its triangle turns down. An audit event
can update a side pane or open a full detail view. The list stays flat,
so the event keeps its bullet when you return.

### Expand in place

```text
▼ Commands
  ▶ socket login
  ▼ socket scan
    …options…
```

Point right while closed and down while open. Hover and focus leave the
direction alone. In Help, ↑ and ↓ move the highlight. The open section
stays put. Press Enter, Space or → to open the new one. You can also
click its name.

If there is nothing to reveal, omit the triangle.
For example, **Top alert types** only gets a triangle when there are
more than two alert types.

### Pick one answer

```text
Access level?

❯ Read alerts, packages, and threats
  socket package score, socket threat-feed

  Upload and compare scans
  socket scan create, socket scan diff, socket ci
```

The chevron marks the answer the next action will use. Move it when the
choice changes. Keep it pointing right. Hovering over another answer
leaves the choice in place. Pressing a row lights it up. The chevron
moves only when you release on that row. Drag off to keep your choice.

Once the browser opens, the answer is final for this sign-in. Swap
the chevron for a check mark. Keep the accent on the chosen answer and
show the other answer in gray on a faint gray background. Drop the
borders and hover effects from both rows.

### Browse records

```text
  File          Size
  icon.png      4 KB
• logo.png     12 KB
  banner.png   36 KB
```

The bullet helps the eye track a row across columns. Moving it changes
which record you inspect. Saving a file is a separate action with its
own control. Keep the bullet separate from status icons and chart dots.

## Spacing and color

- Keep a question close to its choices. In a mockup, leave half a line
  before the choices and a full line before the next action. The rows
  have padding too. Center the button under the chosen label.
- Reserve two terminal cells per row, one for the marker and one for
  a space. Leave both cells blank on unmarked rows. Align headings,
  descriptions, and wrapped lines with the label. Moving the marker
  must never shift the text.
- Indent child rows one level. Keep sibling labels aligned even when a
  border appears. A choice or a record stays at the same depth when selected.
- Use the [terminal palette](../src/utils/terminal/help/palette.mts).
  Selected markers inherit the label’s accent, light purple in dark mode
  and blue in light mode. Keep the selected fill when the pointer returns.
- Use mint for hover across the whole row, including its padding. Reports
  can show a temporary mint bullet on another row while the selected
  bullet stays put. Clear that hover cue when keyboard navigation resumes.
- Show keyboard focus with a flush outline. Pressing a button changes
  its fill without thickening its border. Releasing outside cancels the click.

## Build and check

Share the rules for each screen. Let the browser and the CLI draw it.
Both use the [same clock rules](../src/utils/terminal/header/art.mts) to
pick each frame of the shield and skip frames that have not changed.
Use the [same table controls](../src/utils/terminal/report-columns.mts)
to sort rows and size columns.

When you change a Help row, add its colors to
[helpRowStyles](../src/utils/terminal/help/palette.mts). Run
`node scripts/refresh/header/command-rows.mts` to save the corners
from both themes. Run `pnpm check:assets src/utils/terminal/help`
to check each tile. The native build runs this check too. If a tile is
missing, Help still shows the text and fill. Run
`SOCKET_CLI_DEBUG=1 socket --help` and quit to see which styles it skipped.

The [Help test](../test/unit/src/sea/help/deterministic-navigation.fuzz.test.mts)
tries each pair of actions and each screen size on its list. A seed sets
the order. On Node 26 with FFI, use the seed from a failed test to play
it back.

```sh
FUZZ_SEED=2070 pnpm test:unit deterministic-navigation.fuzz
```

Use the row’s state to draw its marker. In browser mockups, use
`details[open]` or `aria-expanded` for disclosure, `aria-checked` for a
single choice, and `aria-selected` for report rows. Keep decorative
markers out of accessible names.

| Pattern | Reference |
| --- | --- |
| Disclosure | [Help sections](../src/sea/help/panel.mts), [commands](../src/sea/help/commands.mts), [analytics](../src/sea/opentui.mts) |
| Single choice | [Login mockup](../scripts/refresh/header/login-preview.mts), [shared choices](../scripts/refresh/header/preview-choices.mjs) |
| Record | [Native report list](../src/sea/screen.mts), [report mockup](../scripts/refresh/header/report-frame.css) |

[Scan setup](../test/snapshots/termless/cli.native.socket-scan-setup.menu.svg)
and sign-in share the [same controls](../src/sea/start-choices.mts).
Use `❯` for the chosen row. Show the button in that row only.

[Preview the screens](../dev/README.md#build-and-preview) in both themes.
Use the mouse, then the arrow keys. Check that the marker follows the
right state, labels stay aligned at narrow widths, and you can tell what
will happen before pressing Enter.
