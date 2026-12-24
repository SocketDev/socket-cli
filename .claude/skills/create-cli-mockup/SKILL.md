---
name: create-cli-mockup
description: Build or change a Socket CLI mockup in Portless. Use it to try a prompt, a menu, or a report.
---

# Try a CLI change in the browser

You want to see how a new screen will work in Socket CLI.
A mockup lets you try it with sample data. You can even test
both sign-in choices without a real account.

## Build the screen

1. Start at the repo root. Find a [screen like yours](references/preview.md).
   Check which keys the command uses.
2. Pick a [row marker](../../../docs/cli-design.md#row-markers).
   Use the shared frame, prompt rows, and key hints.
3. Keep the words and steps with the command. Add new colors or keys
   to the shared files so each screen can use them.
4. [List the parts](references/preview.md#match-the-cli) for v1 and v2. Say what works now,
   what you want to try, and what only the mockup needs.
5. Add the page to the menu. [Build and open it](references/preview.md#run-the-preview)
   with Portless.

## Try it as a user

Try both themes. Use the keys, then the mouse. Shrink the window.
Check that the focus line hugs the edge of the control.
If the command ships now, match what it shows in the terminal.

Run the [screen and key tests](references/preview.md#check-the-screen).
Share the link. Say which steps are still a mockup.
