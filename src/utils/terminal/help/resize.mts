// Allow brief pauses in a drag without repainting between size changes.
export const helpResizeDelay = 256

// Keep the logo inside the frame and leave room for readable command rows.
export const minHelpColumns = 64

// The browser uses pixels for the same gap the terminal rounds to a row.
export const panelGutter = { pixels: 14, rows: 1 } as const
export const panelInset = 1
export const legendGap = 3

// Leave one row on either side of the logo when the menu has room.
export function headerLayout(columns: number, rows: number) {
  const visible = columns >= 55 && rows >= 14
  return { visible, padding: visible && rows >= 28 ? panelGutter.rows : 0 }
}
