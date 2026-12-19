# koharu-sentry

Sentry for both halves of the app.

The web interface's error events go through the Rust SDK, so the interface
and the native side report as one app. It's Sentry's own Tauri plugin
[sentry-tauri], vendored at v0.9.0 and ported to Tauri 3 and CEF. The links
are under [Sources](#sources).

Nothing runs without consent: the app initializes Sentry only when the
user turned crash reports on in Options (off by default) and
ComicEditor's own DSN was compiled in. Without a client the plugin is
inert and the interface never starts its SDK. What may leave is scrubbed
to an allowlist at `before_send`, in the integration, and again at the
transport, which also re-reads consent per envelope so turning reports
off stops the running session at once.

## Goal

A consented report shows the error and the little context that is safe to
share, from whichever side it came: no screenshot or replay, page content,
paths, URLs, logs, traces, sessions, or user.

## 1. One app

| Part       | Model                                                                                                                | Cite                                                                                                                                                               |
| ---------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| client     | one, the Rust SDK's; the interface's SDK sends through it instead of to Sentry                                       | sentry-tauri's transport passes the browser's events and breadcrumbs to the Rust SDK, and the user, tags, and contexts set in the browser with them [sentry-tauri] |
| scope      | one, the main one: the interface's breadcrumbs and scope changes land there, and native crash reports carry it       |                                                                                                                                                                    |
| session    | none: runs are not counted                                                                                           |                                                                                                                                                                    |
| context    | app, operating system, device architecture and screen, and the GPU the window draws with, allowlisted field by field | Sentry's device, OS, app, and GPU contexts [Sentry contexts]                                                                                                       |
| screenshot | never attached; replays and attachments are dropped at the transport                                                 |                                                                                                                                                                    |

A context the app adds reaches every event from every thread, through the
integration rather than the scope, because a thread copies the scope when it
starts and wouldn't see a change made after.

## 2. Where it differs from sentry-tauri

Each difference is Tauri 3's or Koharu's:

- **No injected browser SDK.** The interface starts its own and takes the
  plugin's transport, breadcrumb, and scope helpers.
- **CEF, not the system web view.** There's no web view context to read, and
  instead of WebView2's and WebKitGTK's crash handlers, Tauri 3's termination
  hook reports a crashed renderer process, whichever runtime the app runs on.
- **No store build types.** Koharu ships through neither the Windows nor the
  Mac App Store.
- **Events the Rust SDK can't parse still go through the scrub.** The browser
  SDK sends some an older Rust SDK refuses, such as debug images that carry
  source maps' IDs [sentry-rust#1267], or tags that aren't strings. Upstream
  forwards those raw, past the scope. Here they're adapted to parse, and the
  debug images go back on before sending, with their paths reduced to file
  names. One that still doesn't parse is dropped, never forwarded raw.
- **No breadcrumb or scope command.** The interface cannot add breadcrumbs,
  user, extra, or contexts to the Rust scope; only known app/window/process
  breadcrumbs are kept, without URLs or window titles.
- **The interface's commands run off the main thread**, which draws the window.

## Sources

Read in November 2026.

- Sentry: [sentry-tauri], [Sentry contexts], [sentry-rust#1267]

[sentry-tauri]: https://github.com/getsentry/sentry-tauri
[Sentry contexts]: https://develop.sentry.dev/sdk/data-model/event-payloads/contexts/
[sentry-rust#1267]: https://github.com/getsentry/sentry-rust/issues/1267
