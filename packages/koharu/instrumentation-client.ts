import * as Sentry from '@sentry/nextjs'

import { reportsEnabled, tauriOptions } from '@/lib/sentry'

// Error reporting is off by default and starts only with the user's
// consent and ComicEditor's own DSN compiled into the Rust side, which
// `reportsEnabled` asks about. Without both, the SDK is never
// initialized: no replay, no console capture, no breadcrumbs, no traces,
// and nothing leaves the machine. Errors before the answer arrives are
// not reported; that is the consent-first trade.
void reportsEnabled().then((enabled) => {
  if (enabled) {
    Sentry.init({ ...tauriOptions })
  }
})
