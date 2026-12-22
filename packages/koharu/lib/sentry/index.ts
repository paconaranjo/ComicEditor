// Sentry's Tauri plugin, the interface's half: its error events go to the
// Rust SDK (crates/koharu-sentry), which sends them with its own release
// and context, scrubbed again there. Vendored from getsentry/sentry-tauri
// js/index.ts at f83b7225301e327884c3ba62a51bba6d324c3871 (v0.9.0).
// Divergences, all consent and scrubbing: the SDK is initialized only
// when the Rust side says reports are on with ComicEditor's own DSN
// (`plugin:sentry|enabled`), there is no replay, console logging, trace,
// breadcrumb, or scope forwarding, and every event is scrubbed to an
// allowlist before it crosses to Rust.
import type {
  BaseTransportOptions,
  ExhaustiveDataCollection,
  ErrorEvent,
  Transport,
  TransportMakeRequestResponse,
  TransportRequest,
} from '@sentry/core'
import { createTransport, type BrowserOptions } from '@sentry/nextjs'
import { invoke } from '@tauri-apps/api/core'

import { normalizeUrlsIntegration } from './normalize'

// If IPC fails this is usually due to permissions. We quit sending because we
// can't recover from this and we don't want to spam the console with errors.
let ipcFailed = false

/** Creates a Transport that passes envelopes to the Tauri Rust process. */
function makeRendererTransport(options: BaseTransportOptions): Transport {
  return createTransport(
    options,
    async (request: TransportRequest): Promise<TransportMakeRequestResponse> => {
      if (ipcFailed) {
        return { statusCode: 200 }
      }

      try {
        await invoke('plugin:sentry|envelope', { envelope: request.body })
      } catch (e) {
        console.error('Failed to send envelope to Rust:', e)
        ipcFailed = true
      }

      // Since the Rust process handles sending of envelopes and rate limiting, we always
      // return 200 OK to the renderers.
      return { statusCode: 200 }
    },
  )
}

const PATH_OR_URL =
  /(?:[a-zA-Z]:[\\/]|\\\\|\/(?:home|Users|root|tmp|var|etc|opt|mnt|media|private)\/|~\/|https?:\/\/|file:\/\/|tauri:\/\/|ipc:\/\/)[^\s"'`<>]*/g
const EMAIL = /[^\s"'`<>@]+@[^\s"'`<>@]+\.[^\s"'`<>@]+/g
const CREDENTIAL = /\b(?:sk[-_]|ghp_|gho_|github_pat_|AKIA|xox[bap]-)[A-Za-z0-9_-]+/g
const QUOTED = /"[^"]*"|'[^']*'|`[^`]*`/g

/** Redacts paths, URLs, addresses, credentials, and quoted text. */
export function scrubText(text: string): string {
  return text
    .replace(QUOTED, '[redacted]')
    .replace(PATH_OR_URL, '[path]')
    .replace(EMAIL, '[redacted]')
    .replace(CREDENTIAL, '[redacted]')
    .slice(0, 500)
}

function basename(name: string): string {
  return name.split(/[?#]/)[0].split(/[\\/]/).pop() ?? name
}

/**
 * The event as it may cross to Rust: no user, request, extra, breadcrumbs,
 * transaction, or arbitrary contexts; stack frames keep function and file
 * name only. Rust scrubs again at the transport, so this is the first of
 * two gates, not the only one.
 */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  delete event.user
  delete event.request
  delete event.extra
  delete event.breadcrumbs
  delete event.transaction
  delete event.server_name
  event.fingerprint = ['{{ default }}']
  if (event.message) event.message = scrubText(event.message)
  if (event.logentry?.message) {
    event.logentry.message = scrubText(event.logentry.message)
    delete event.logentry.params
  }
  if (event.contexts) {
    for (const key of Object.keys(event.contexts)) {
      if (!['app', 'os', 'runtime', 'device', 'gpu', 'browser'].includes(key)) {
        delete event.contexts[key]
      }
    }
    const device = event.contexts.device
    if (device) {
      delete device.name
      delete device.model
      delete device.model_id
      delete device.timezone
    }
  }
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value)
    for (const frame of exception.stacktrace?.frames ?? []) {
      if (frame.filename) frame.filename = basename(frame.filename)
      delete frame.abs_path
      delete frame.pre_context
      delete frame.context_line
      delete frame.post_context
      delete frame.vars
    }
  }
  for (const image of event.debug_meta?.images ?? []) {
    if ('code_file' in image && typeof image.code_file === 'string') {
      image.code_file = basename(image.code_file)
    }
    if ('debug_file' in image && typeof image.debug_file === 'string') {
      image.debug_file = basename(image.debug_file)
    }
  }
  if (event.tags) {
    for (const key of Object.keys(event.tags)) {
      if (!['event.process', 'tauri.webview', 'tauri.window'].includes(key)) {
        delete event.tags[key]
      }
    }
  }
  return event
}

/** The options that send the interface's error events through the Rust SDK. */
export const tauriOptions = {
  // We don't send from the browser but a DSN is required for the SDK to start.
  // It is a dummy: the real DSN is ComicEditor's own, compiled into Rust,
  // and Rust drops everything without consent.
  dsn: 'https://123456@dummy.dsn/0',
  // Nothing is collected beyond the scrubbed error itself.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    frameContextLines: 0,
  } satisfies ExhaustiveDataCollection,
  maxBreadcrumbs: 0,
  tracesSampleRate: 0,
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 0,
  // No session, replay, console, or breadcrumb capture: only errors, and
  // the app session is not tracked either.
  integrations: (integrations) => [
    ...integrations.filter(
      (i) =>
        ![
          'BrowserSession',
          'Replay',
          'Console',
          'Breadcrumbs',
          'HttpContext',
          'BrowserTracing',
        ].includes(i.name),
    ),
    normalizeUrlsIntegration(),
  ],
  transport: makeRendererTransport,
  beforeBreadcrumb: () => null,
  beforeSend: scrubEvent,
  beforeSendLog: () => null,
  beforeSendMetric: () => null,
  beforeSendTransaction: () => null,
  // The Rust SDK cannot parse streamed span envelope items
  traceLifecycle: 'static',
} satisfies BrowserOptions

/**
 * Whether the Rust side initialized Sentry: consent on and ComicEditor's
 * own DSN compiled in. Anything else (no Tauri, command missing, error)
 * is no, and the interface SDK is never initialized.
 */
export async function reportsEnabled(): Promise<boolean> {
  try {
    return (await invoke<boolean>('plugin:sentry|enabled')) === true
  } catch {
    return false
  }
}

/**
 * Whether ComicEditor's own Sentry DSN was compiled in. Options shows
 * the crash-report switch only then; anything else (no Tauri, command
 * missing, error) hides it rather than offering a switch that cannot
 * send anywhere.
 */
export async function reportsConfigured(): Promise<boolean> {
  try {
    return (await invoke<boolean>('plugin:sentry|configured')) === true
  } catch {
    return false
  }
}
