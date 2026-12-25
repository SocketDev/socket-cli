const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
let relativeTime: Intl.RelativeTimeFormat | undefined

export function msAtHome(isoTimeStamp: string): string {
  const delta = Date.now() - Date.parse(isoTimeStamp)
  if (!Number.isFinite(delta) || delta >= 7 * day) {
    return isoTimeStamp.slice(0, 10)
  }
  relativeTime ??= new Intl.RelativeTimeFormat('en', {
    numeric: 'always',
    style: 'short',
  })
  if (delta < hour) {
    return relativeTime.format(-Math.round(delta / minute), 'minute')
  }
  if (delta < day) {
    return relativeTime.format(-(delta / hour).toFixed(1), 'hour')
  }
  return relativeTime.format(-(delta / day).toFixed(1), 'day')
}
