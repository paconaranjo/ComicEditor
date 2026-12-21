//! Sentry's Tauri plugin for a Tauri 3 app: the web interface's error
//! events go through the Rust SDK, so both sides report as one app.
//!
//! Nothing here runs without consent: the app initializes Sentry only
//! when the user turned crash reports on in Options and ComicEditor's
//! own DSN was compiled in ([`own_dsn`]). Without a client the plugin is
//! inert, its commands drop what they are given, and `enabled` tells the
//! interface not to start its SDK. What may leave is scrubbed to an
//! allowlist (`scrub`): no screenshots, replays, attachments, logs,
//! traces, sessions, user, request, paths, or page content.
//!
//! Vendored from getsentry/sentry-tauri at f83b7225301e327884c3ba62a51bba6d324c3871
//! (v0.9.0, MIT OR Apache-2.0), written for Tauri 2. The port diverges where
//! Tauri 3 or Koharu does:
//! - The plugin is built with `plugin::Builder`, since Tauri 3's `Plugin`
//!   trait has no `extend_api` to register commands with.
//! - No browser SDK is injected; the app starts its own, only when the
//!   plugin's `enabled` command says it may, and takes the transport
//!   helper. There are no breadcrumb or scope helpers to take.
//! - The wry webview context and the WebView2 and WebKitGTK crash handlers
//!   go; Tauri 3's runtime-independent termination hook reports renderer
//!   crashes ([`web_content_process_terminated`]).
//! - The Windows and Mac App Store build types go; Koharu ships through
//!   neither.

mod breadcrumbs;
mod browser;
mod commands;
mod context;
mod process;
mod scrub;
mod termination;
mod transport;

use std::{borrow::Cow, sync::Arc};

use sentry::{
    ClientOptions, Hub,
    protocol::{ClientSdkInfo, ClientSdkPackage, Context, Event},
};
use tauri::{
    Manager as _, Runtime, generate_handler,
    plugin::{Builder, TauriPlugin},
};

pub use breadcrumbs::{BreadcrumbOptions, EventFilter};
pub use scrub::{scrub_breadcrumb, scrub_event};
pub use termination::web_content_process_terminated;
pub use transport::Transport;

pub(crate) fn add_sdk_package(sdk: &mut Cow<'_, ClientSdkInfo>) {
    sdk.to_mut().packages.push(ClientSdkPackage {
        name: "cargo:koharu-sentry".into(),
        version: env!("CARGO_PKG_VERSION").into(),
    });
}

/// The Sentry integration whose context the plugin fills in: add it to the
/// client options before `sentry::init`, then add [`plugin`] to the app.
#[derive(Debug, Clone, Default)]
pub struct Sentry {
    breadcrumbs: Arc<BreadcrumbOptions>,
    context: Arc<context::TauriContext>,
}

impl Sentry {
    #[must_use]
    pub fn new(breadcrumbs: BreadcrumbOptions) -> Self {
        Self {
            breadcrumbs: Arc::new(breadcrumbs),
            ..Default::default()
        }
    }
}

/// Adds `context` under `key` to every event that lacks one, from any
/// thread, through the main hub's [`Sentry`] integration. Without a
/// client (no consent, or no own DSN) it records nothing.
pub fn set_context(key: &str, context: impl Into<Context>) {
    if Hub::main().client().is_some() {
        Hub::main().with_integration(|sentry: &Sentry| sentry.context.add(key, context.into()));
    }
}

/// ComicEditor's own Sentry DSN, compiled in from
/// `COMICEDITOR_SENTRY_DSN`, or nothing. The upstream `SENTRY_DSN` name
/// is deliberately not read, so a build that inherits upstream's
/// environment cannot report to upstream's project; a DSN that is
/// absent, malformed, not HTTPS, or carries a secret key is no DSN.
#[must_use]
pub fn own_dsn() -> Option<sentry::types::Dsn> {
    option_env!("COMICEDITOR_SENTRY_DSN").and_then(validate_dsn)
}

fn validate_dsn(raw: &str) -> Option<sentry::types::Dsn> {
    let dsn: sentry::types::Dsn = raw.trim().parse().ok()?;
    let host = dsn.host();
    (dsn.scheme() == sentry::types::Scheme::Https
        && dsn.secret_key().is_none()
        && dsn.public_key().len() >= 16
        && dsn.public_key().bytes().all(|b| b.is_ascii_hexdigit())
        && host.contains('.')
        && host != "dummy.dsn"
        && !host.ends_with(".localhost")
        && host != "localhost")
        .then_some(dsn)
}

impl sentry::Integration for Sentry {
    fn name(&self) -> &'static str {
        "tauri"
    }

    fn process_event(
        &self,
        mut event: Event<'static>,
        _options: &ClientOptions,
    ) -> Option<Event<'static>> {
        if let Some(sdk) = event.sdk.as_mut() {
            add_sdk_package(sdk);
        }
        process::tag_rust_event(&mut event.tags);
        self.context.apply(&mut event);
        scrub::scrub_event(event)
    }
}

/// The plugin for the [`Sentry`] integration of the main hub's client.
/// Without a client (reports off, or no own DSN) it is inert: no
/// breadcrumbs are collected, no context is recorded, and its commands
/// drop what they are given instead of failing the app's start.
#[must_use]
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    let client = Hub::main().client();
    let sentry = Hub::main()
        .with_integration(|sentry: &Sentry| Some(sentry.clone()))
        .unwrap_or_default();
    let context = Arc::clone(&sentry.context);
    let builder = Builder::<R>::new("sentry")
        .invoke_handler(generate_handler![
            commands::envelope,
            commands::enabled,
            commands::configured
        ])
        .setup(move |app, _| {
            let client = Hub::main().client();
            if client.is_some() {
                context.initialize(app);
            }
            app.manage(client.map(|client| (*client).clone()));
            Ok(())
        });
    if client.is_some() {
        breadcrumbs::attach(builder, sentry.breadcrumbs, sentry.context).build()
    } else {
        builder.build()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integration_adds_sdk_metadata() {
        let options = ClientOptions::new().add_integration(Sentry::default());
        let events = sentry::test::with_captured_events_options(
            || {
                sentry::capture_message("test", sentry::Level::Info);
            },
            options,
        );

        let sdk = events[0].sdk.as_ref().expect("an event has its SDK");
        assert!(sdk.integrations.iter().any(|i| i == "tauri"));
        assert!(sdk.packages.iter().any(|p| p.name == "cargo:koharu-sentry"));
        assert_eq!(events[0].tags["event.process"], "rust");
    }

    #[test]
    fn only_a_well_formed_https_dsn_counts() {
        assert!(
            validate_dsn("https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42")
                .is_some()
        );
        for raw in [
            "",
            "not a dsn",
            "http://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42",
            "https://123456@dummy.dsn/0",
            "https://0123456789abcdef0123456789abcdef:secret@o1.ingest.sentry.io/42",
            "https://0123456789abcdef0123456789abcdef@localhost/42",
        ] {
            assert!(validate_dsn(raw).is_none(), "{raw}");
        }
    }
}
