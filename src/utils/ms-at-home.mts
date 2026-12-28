const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
let relativeTime: Intl.RelativeTimeFormat | undefined

export function msAtHome(isoTimeStamp: string): string {
  const delta = Date.now() - Date.parse(isoTimeStamp)
  if (!Number.isFinite(delta) || delta < -minute || delta >= 7 * day) {
    return isoTimeStamp.slice(0, 10)
  }
  const elapsed = Math.max(0, delta)
  relativeTime ??= new Intl.RelativeTimeFormat('en', {
    numeric: 'always',
    style: 'short',
  })
  if (elapsed < hour) {
    return relativeTime.format(-Math.round(elapsed / minute), 'minute')
  }
  if (elapsed < day) {
    return relativeTime.format(
      -(Math.round((elapsed / hour) * 10) / 10),
      'hour',
    )
  }
  return relativeTime.format(-(Math.round((elapsed / day) * 10) / 10), 'day')
}
