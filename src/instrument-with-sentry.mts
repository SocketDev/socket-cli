// This should ONLY be included in the special Sentry build!
// Otherwise the Sentry dependency won't even be present in the manifest.

import { createRequire } from 'node:module'

import constants from './constants.mts'
import { logger } from './utils/logger.mts'
import { scrubData, scrubText } from './utils/telemetry/scrub.mts'

import type { ErrorEvent } from '@sentry/node'

if (constants.ENV.INLINED_SOCKET_CLI_SENTRY_BUILD) {
  const require = createRequire(import.meta.url)
  const Sentry = /*@__PURE__*/ require('@sentry/node')
  Sentry.init({
    beforeSend(event: ErrorEvent) {
      // Leave Sentry IDs intact. Some have the same shape as legacy keys.
      const clean = { ...event }
      if (event.message) {
        clean.message = scrubText(event.message)
      }
      if (event.extra) {
        clean.extra = scrubData(event.extra)
      }
      if (event.request) {
        // The OAuth callback can put sign-in data in the request URL.
        const { method } = event.request
        clean.request = method ? { method: scrubText(method) } : {}
      }
      if (event.exception?.values) {
        clean.exception = {
          ...event.exception,
          values: event.exception.values.map(exception =>
            exception.value
              ? { ...exception, value: scrubText(exception.value) }
              : exception,
          ),
        }
      }
      if (event.breadcrumbs) {
        clean.breadcrumbs = event.breadcrumbs.map(crumb => ({
          ...crumb,
          ...(crumb.message && { message: scrubText(crumb.message) }),
          ...(crumb.data && { data: scrubData(crumb.data) }),
        }))
      }
      return clean
    },
    onFatalError(error: Error) {
      // Defer module loads until after Sentry.init is called.
      if (constants.ENV.SOCKET_CLI_DEBUG) {
        logger.fail('[DEBUG] [Sentry onFatalError]:', error)
      }
    },
    dsn: 'https://66736701db8e4ffac046bd09fa6aaced@o555220.ingest.us.sentry.io/4508846967619585',
    enabled: true,
    integrations: [],
  })
  Sentry.setTag(
    'environment',
    constants.ENV.INLINED_SOCKET_CLI_PUBLISHED_BUILD
      ? 'pub'
      : constants.ENV.NODE_ENV,
  )
  Sentry.setTag('version', constants.ENV.INLINED_SOCKET_CLI_VERSION_HASH)
  if (constants.ENV.SOCKET_CLI_DEBUG) {
    Sentry.setTag('debugging', true)
    logger.info('[DEBUG] Set up Sentry.')
  } else {
    Sentry.setTag('debugging', false)
  }
  const {
    kInternalsSymbol,
    [kInternalsSymbol as unknown as 'Symbol(kInternalsSymbol)']: { setSentry },
  } = constants
  setSentry(Sentry)
} else if (constants.ENV.SOCKET_CLI_DEBUG) {
  logger.info('[DEBUG] Sentry disabled explicitly.')
}
