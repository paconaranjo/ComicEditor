# koharu

Koharu's process.

It starts the app in the order the rest of it depends on, and owns what only
the process can: crash reporting, the logs, the console, and closing on a
panic. The app itself, its window and its commands, is `koharu-desktop`.

## Goal

No failure leaves the app half running, and none is reported anywhere
unless the user turned crash reports on in Options (off by default) and
ComicEditor's own Sentry DSN was compiled in. With both, a panic on any
thread and an error the interface hits reach the same scrubbed report.

## 1. Start

The process starts in this order, each step needing the ones before it:

1. **Crash reporting.** Sentry starts first, but only with consent and
   ComicEditor's own DSN (`COMICEDITOR_SENTRY_DSN` at build time; the
   upstream `SENTRY_DSN` is not read). Without either, nothing is
   initialized. A consented report is a scrubbed error event only: no
   screenshot or replay, native dump, logs, traces, sessions, or user,
   and no paths or page content. Threads copy the main scope when they
   start, so it starts before any of them.
2. **Arguments**, then the panic handler, then the logs.
3. **One async runtime**, which the app's commands and the pipeline's scheduler
   share, so neither waits on the other's scheduler.
4. **The app**, handed the build's Tauri context.

## 2. Diagnostics

- **Logs.** Logs stay local, on standard error, filtered by `RUST_LOG`.
  Only errors go to Sentry as issues, and only when reporting is on;
  spans, logs, and log breadcrumbs are never sent.
- **Panics.** A panic on any thread is reported when reporting is on, then the user is told
  and the app closes, so it never runs on with a thread gone. A thread that
  panicked may have held a lock or left a model half loaded, and an app that
  seems to run but no longer answers loses work silently.
- **The console.** A Windows release build is a windowed program with no
  console of its own. Started from a terminal, it attaches to that terminal's
  console, so its logs still show there.
- **Linux.** CEF's Linux builds read glibc's 32-bit memory statistics, which
  overflow once the models' heap passes 2 GiB, so the program answers that call
  itself with figures that fit.
