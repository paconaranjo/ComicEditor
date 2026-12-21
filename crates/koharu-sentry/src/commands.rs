//! Upstream: src/commands.rs. Divergences, all consent and scrubbing:
//! - `envelope` drops everything when reports are off or no client was
//!   initialized, and drops every item that is not an error event:
//!   attachments, replays, sessions, transactions, and logs never cross.
//! - An envelope that still doesn't parse after `browser::adapt` is
//!   dropped, never forwarded raw past the scrub (upstream sends it raw;
//!   sentry-rust#1267).
//! - There is no breadcrumb or scope command: the interface cannot add
//!   breadcrumbs, user, extra, or contexts to the Rust scope.
//! - `enabled` tells the interface whether it may initialize its SDK at
//!   all: only with consent and ComicEditor's own DSN compiled in, which
//!   is exactly when a client exists and consent still holds.
//! - `configured` tells Options whether to show the consent switch at
//!   all: without ComicEditor's own DSN there is nowhere to report, so
//!   the Privacy section stays hidden instead of offering a dead switch.

use sentry::{Client, Envelope, Hub};
use serde::Deserialize;
use tauri::{Runtime, State, Webview};

use crate::process::WebviewTags;

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
#[allow(missing_docs)]
pub enum Buffer {
    Text(String),
    Raw(Vec<u8>),
}

/// Whether ComicEditor's own Sentry DSN was compiled in. The DSN itself
/// never crosses to the interface.
#[tauri::command]
pub fn configured() -> bool {
    crate::own_dsn().is_some()
}

/// Whether the interface may start its Sentry SDK.
#[tauri::command]
pub fn enabled(sentry_client: State<'_, Option<Client>>) -> bool {
    sentry_client.is_some() && koharu_config::PrivacyConfig::consented()
}

#[tauri::command]
pub async fn envelope<R: Runtime>(
    webview: Webview<R>,
    sentry_client: State<'_, Option<Client>>,
    envelope: Buffer,
) -> Result<(), ()> {
    if sentry_client.is_none() || !koharu_config::PrivacyConfig::consented() {
        return Ok(());
    }
    let tags = WebviewTags::new(&webview);
    let buffer = match envelope {
        Buffer::Text(str) => str.into_bytes(),
        Buffer::Raw(vec) => vec,
    };

    let parsed = Envelope::from_slice(&buffer).or_else(|error| {
        crate::browser::adapt(&buffer)
            .ok_or(error)
            .and_then(|stripped| Envelope::from_slice(&stripped))
    });
    let Ok(envelope) = parsed else {
        return Ok(());
    };

    // Only the error event crosses; every other item is dropped here,
    // and the transport drops it again if another path produced it.
    let Some(mut event) = envelope.event().cloned() else {
        return Ok(());
    };
    event.platform = "javascript".into();

    // These come from the Rust config, so remove what came from the
    // browser SDK. The scrub removes user, request, and extra whole.
    event.release = None;
    event.environment = None;
    event.dist = None;
    event.user = None;
    event.request = None;
    event.extra.clear();

    let hub = Hub::main();
    hub.with_scope(
        |scope| tags.apply_to_scope(scope),
        || {
            hub.capture_event(event);
        },
    );
    Ok(())
}
