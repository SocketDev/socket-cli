// Reserve room for a useful description column and at least one leader dot.
const descriptionColumns = 28
const leaderColumns = 3

export function detailColumns(
  labels: readonly string[],
  available: number,
  longestDescription: number,
) {
  const maxLabel = available - descriptionColumns - leaderColumns
  let longest = 0
  for (const label of labels) {
    if (label.length <= maxLabel) {
      longest = Math.max(longest, label.length)
    }
  }
  // Anchor the description block to the right. When space is tight, let
  // descriptions wrap and keep the longest label that fits on the same row.
  return Math.max(longest + leaderColumns, available - longestDescription)
}

export function detailLeader(label: string, columns: number): string {
  // Leave one cell between the dots and the text on either side.
  return '·'.repeat(Math.max(0, columns - label.length - 2))
}
