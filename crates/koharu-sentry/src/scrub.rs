//! Strict scrubbing for every report that leaves the machine, applied at
//! `before_send`, in the integration, and again at the transport, so no
//! path (Rust, interface, scope) can carry what another removed.
//!
//! The rule is an allowlist, not a denylist: user, request, extra,
//! attachments, screenshots, replays, logs, traces, and sessions never go;
//! breadcrumbs keep only known app/window/process events with no URLs,
//! titles, or paths; contexts keep only app/OS/runtime/device-arch/GPU/
//! browser basics; free text is redacted for paths, URLs, addresses, and
//! credential shapes and capped, because an error message can embed a
//! file name or page text.

use std::borrow::Cow;

use sentry::{
    Breadcrumb,
    protocol::{Context, DebugImage, Event, Exception, Frame, Map, Stacktrace, Value, Values},
};

const MAX_TEXT: usize = 500;

/// Redacts paths, URLs, e-mail and IP addresses, credential shapes, long
/// hex, and quoted segments from free text, then caps its length.
pub fn scrub_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len().min(MAX_TEXT));
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let rest = &text[i..];
        // Quoted segments can be page text or a file name verbatim.
        if let Some(quote) = rest
            .chars()
            .next()
            .filter(|c| matches!(c, '"' | '\'' | '`'))
            && let Some(end) = rest[quote.len_utf8()..].find(quote)
            && end > 0
        {
            out.push_str("[redacted]");
            i += quote.len_utf8() + end + quote.len_utf8();
            continue;
        }
        if starts_url(rest) {
            out.push_str("[url]");
            i += consume_until(rest, |c| {
                c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>')
            });
            continue;
        }
        // A path can be embedded in a token ("at=(C:\\…\\page 01.png)"):
        // keep the prefix, redact from the path start, spaces included.
        if let Some(start) = embedded_path_start(rest) {
            out.push_str(&rest[..start]);
            out.push_str("[path]");
            i += start + consume_path(&rest[start..]);
            continue;
        }
        // One whitespace-delimited token at a time for the token shapes.
        let token_len = consume_until(rest, |c| c.is_whitespace());
        if token_len == 0 {
            let ch = rest.chars().next().expect("non-empty rest");
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }
        let token = &rest[..token_len];
        let (lead, core, trail) = trim_token(token);
        if is_sensitive_token(core) {
            out.push_str(lead);
            out.push_str("[redacted]");
            out.push_str(trail);
        } else {
            out.push_str(token);
        }
        i += token_len;
        if out.chars().count() > MAX_TEXT {
            break;
        }
    }
    if out.chars().count() > MAX_TEXT {
        out = out.chars().take(MAX_TEXT).collect();
        out.push('…');
    }
    out
}

fn consume_until(text: &str, stop: impl Fn(char) -> bool) -> usize {
    text.char_indices()
        .find(|(_, c)| stop(*c))
        .map_or(text.len(), |(index, _)| index)
}

/// A path may contain spaces ("page 01.png", "My Comics\\page.png"), so
/// it continues across a space while the next word still looks like part
/// of a path and no file extension has ended it; prose after it ("…
/// 01.png failed") is kept. A quote, newline, or separator ends it too.
fn consume_path(text: &str) -> usize {
    let stop = |c: char| matches!(c, '"' | '\'' | '`' | '\n' | '\r' | ';' | '|');
    let mut end = consume_until(text, |c| c.is_whitespace() || stop(c));
    loop {
        let rest = &text[end..];
        if !rest.starts_with(' ') || has_extension(&text[..end]) {
            return end;
        }
        let next = &rest[1..];
        let next_len = consume_until(next, |c| c.is_whitespace() || stop(c));
        let word = &next[..next_len];
        let pathy = word.contains(['.', '/', '\\'])
            || (!word.is_empty() && word.bytes().all(|b| b.is_ascii_digit()));
        if !pathy {
            return end;
        }
        end += 1 + next_len;
    }
}

/// Whether the last path segment already ends in a file extension.
fn has_extension(path: &str) -> bool {
    let segment = path.rsplit(['/', '\\']).next().unwrap_or(path);
    segment.rsplit_once('.').is_some_and(|(_, extension)| {
        (2..=5).contains(&extension.len()) && extension.bytes().all(|b| b.is_ascii_alphanumeric())
    })
}

fn starts_url(text: &str) -> bool {
    let lower = text.get(..16).unwrap_or(text).to_ascii_lowercase();
    [
        "http://", "https://", "file://", "tauri://", "ipc://", "ftp://",
    ]
    .iter()
    .any(|scheme| lower.starts_with(scheme))
}

/// Byte index where a path starts inside the first token, if any.
fn embedded_path_start(text: &str) -> Option<usize> {
    let token_end = consume_until(text, |c| c.is_whitespace());
    (0..token_end).find(|&index| text.is_char_boundary(index) && starts_path(&text[index..]))
}

fn starts_path(text: &str) -> bool {
    let bytes = text.as_bytes();
    // Windows drive (C:\ or C:/) and UNC (\\server\share).
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/')
    {
        return true;
    }
    if text.starts_with("\\\\") {
        return true;
    }
    [
        "/home/",
        "/Users/",
        "/root/",
        "/tmp/",
        "/var/",
        "/etc/",
        "/opt/",
        "/mnt/",
        "/media/",
        "/private/",
        "~/",
    ]
    .iter()
    .any(|prefix| text.starts_with(prefix))
}

fn trim_token(token: &str) -> (&str, &str, &str) {
    let lead_len = token.len() - token.trim_start_matches(|c: char| "([{<".contains(c)).len();
    let trail_len = token.len()
        - token
            .trim_end_matches(|c: char| ")]}>.,:;!?".contains(c))
            .len();
    if lead_len + trail_len >= token.len() {
        return ("", token, "");
    }
    (
        &token[..lead_len],
        &token[lead_len..token.len() - trail_len],
        &token[token.len() - trail_len..],
    )
}

fn is_sensitive_token(token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    // E-mail address.
    if let Some((local, domain)) = token.split_once('@')
        && !local.is_empty()
        && domain.contains('.')
        && !domain.starts_with('.')
    {
        return true;
    }
    // IPv4 address.
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() == 4
        && parts.iter().all(|part| {
            !part.is_empty() && part.len() <= 3 && part.bytes().all(|b| b.is_ascii_digit())
        })
    {
        return true;
    }
    if token.contains("://")
        || token.contains(":\\")
        || token.contains("/home/")
        || token.contains("/Users/")
        || token.contains("\\Users\\")
    {
        return true;
    }
    let lower = token.to_ascii_lowercase();
    if [
        "sk-",
        "sk_",
        "ghp_",
        "gho_",
        "github_pat_",
        "akia",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "bearer",
        "api_key",
        "apikey",
        "password",
        "secret",
        "token=",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
    {
        return true;
    }
    // A JWT or a long hex/identifier run (keys, machine ids, hashes).
    if token.starts_with("eyJ") && token.matches('.').count() >= 2 {
        return true;
    }
    token.len() >= 32 && token.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

/// The last path segment, for a file or package name that may carry a
/// directory. A URL keeps only its last segment too.
fn basename(name: &str) -> String {
    let name = name.split(['?', '#']).next().unwrap_or(name);
    name.rsplit(['/', '\\']).next().unwrap_or(name).to_owned()
}

fn scrub_frame(frame: &mut Frame) {
    frame.function = frame.function.take().map(|value| scrub_text(&value));
    frame.symbol = frame.symbol.take().map(|value| scrub_text(&value));
    frame.module = frame.module.take().map(|value| scrub_text(&value));
    frame.package = frame.package.take().map(|value| basename(&value));
    frame.filename = frame.filename.take().map(|value| basename(&value));
    frame.abs_path = None;
    frame.pre_context.clear();
    frame.context_line = None;
    frame.post_context.clear();
    frame.vars.clear();
}

fn scrub_stacktrace(stacktrace: &mut Stacktrace) {
    for frame in &mut stacktrace.frames {
        scrub_frame(frame);
    }
    stacktrace.registers.clear();
}

fn scrub_exception(exception: &mut Exception) {
    exception.value = exception.value.take().map(|value| scrub_text(&value));
    if let Some(stacktrace) = &mut exception.stacktrace {
        scrub_stacktrace(stacktrace);
    }
    exception.raw_stacktrace = None;
    if let Some(mechanism) = &mut exception.mechanism {
        mechanism.description = mechanism.description.take().map(|value| scrub_text(&value));
        mechanism.help_link = None;
        mechanism.data.clear();
    }
}

const TAURI_EVENTS: &[&str] = &[
    "app.ready",
    "app.exit-requested",
    "app.exit",
    "app.resumed",
    "window.created",
    "window.focus",
    "window.blur",
    "window.close-requested",
    "window.destroyed",
    "window.theme-changed",
    "window.scale-change",
    "window.drag-drop",
    "webview.created",
    "webview.drag-drop",
];

const EXIT_REASONS: &[&str] = &[
    "clean-exit",
    "killed",
    "crashed",
    "oom",
    "launch-failed",
    "integrity-failure",
    "abnormal-exit",
];

fn is_label(value: &Value) -> bool {
    value.as_str().is_some_and(|label| {
        !label.is_empty()
            && label.len() <= 64
            && label
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    })
}

/// Keeps only a known app/window/process breadcrumb, with allowlisted
/// data. Navigation and page-load crumbs (they carry URLs), log crumbs,
/// UI crumbs (they can carry page text), and everything else are dropped.
pub fn scrub_breadcrumb(mut breadcrumb: Breadcrumb) -> Option<Breadcrumb> {
    let message = breadcrumb.message.as_deref()?;
    let keep: &[&str] = match breadcrumb.category.as_deref() {
        Some("tauri") if TAURI_EVENTS.contains(&message) => {
            &["label", "theme", "scale_factor", "code"]
        }
        Some("child-process")
            if EXIT_REASONS
                .iter()
                .any(|reason| message == format!("'webview' process exited with '{reason}'")) =>
        {
            &["label", "reason", "error_code"]
        }
        _ => return None,
    };
    breadcrumb.data.retain(|key, value| {
        keep.contains(&key.as_str())
            && match key.as_str() {
                "label" => is_label(value),
                "theme" => matches!(value.as_str(), Some("light" | "dark")),
                "reason" => value
                    .as_str()
                    .is_some_and(|reason| EXIT_REASONS.contains(&reason)),
                _ => value.is_number(),
            }
    });
    Some(breadcrumb)
}

fn keep_other(other: &mut Map<String, Value>, keys: &[&str]) {
    other.retain(|key, _| keys.contains(&key.as_str()));
}

fn scrub_contexts(contexts: &mut Map<String, Context>) {
    contexts.retain(|key, context| match (key.as_str(), context) {
        ("app", Context::App(app)) => {
            app.device_app_hash = None;
            app.app_build = None;
            keep_other(&mut app.other, &["app_arch", "in_foreground"]);
            true
        }
        ("os", Context::Os(os)) => {
            os.build = None;
            os.kernel_version = None;
            os.rooted = None;
            os.other.clear();
            true
        }
        ("runtime", Context::Runtime(runtime)) => {
            runtime.other.clear();
            true
        }
        ("device", Context::Device(device)) => {
            device.name = None;
            device.family = None;
            device.model = None;
            device.model_id = None;
            device.battery_level = None;
            device.orientation = None;
            device.simulator = None;
            device.memory_size = None;
            device.free_memory = None;
            device.usable_memory = None;
            device.storage_size = None;
            device.free_storage = None;
            device.external_storage_size = None;
            device.external_free_storage = None;
            device.boot_time = None;
            device.timezone = None;
            keep_other(&mut device.other, &["screen_resolution", "screen_density"]);
            true
        }
        ("gpu", Context::Gpu(gpu)) => {
            gpu.other.clear();
            true
        }
        ("browser", Context::Browser(browser)) => {
            browser.other.clear();
            true
        }
        _ => false,
    });
}

/// The whole event, reduced to what a consented report may carry.
pub fn scrub_event(mut event: Event<'static>) -> Option<Event<'static>> {
    event.fingerprint = Cow::Owned(vec![Cow::Borrowed("{{ default }}")]);
    event.culprit = event.culprit.take().map(|value| scrub_text(&value));
    event.transaction = None;
    event.message = event.message.take().map(|value| scrub_text(&value));
    if let Some(logentry) = &mut event.logentry {
        logentry.message = scrub_text(&logentry.message);
        logentry.params.clear();
    }
    event.logger = event.logger.take().filter(|logger| {
        logger
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ':' | '-' | '.'))
    });
    event.modules.clear();
    event.server_name = None;
    event.user = None;
    event.request = None;
    scrub_contexts(&mut event.contexts);
    event.breadcrumbs = Values::from(
        std::mem::take(&mut event.breadcrumbs)
            .values
            .into_iter()
            .filter_map(scrub_breadcrumb)
            .collect::<Vec<_>>(),
    );
    for exception in &mut event.exception {
        scrub_exception(exception);
    }
    if let Some(stacktrace) = &mut event.stacktrace {
        scrub_stacktrace(stacktrace);
    }
    event.template = None;
    for thread in &mut event.threads {
        if let Some(stacktrace) = &mut thread.stacktrace {
            scrub_stacktrace(stacktrace);
        }
        thread.raw_stacktrace = None;
    }
    event.tags.retain(|key, value| {
        matches!(
            key.as_str(),
            "event.process" | "tauri.webview" | "tauri.window"
        ) && is_label(&Value::String(value.clone()))
    });
    event.extra.clear();
    for image in &mut event.debug_meta.to_mut().images {
        match image {
            DebugImage::Apple(image) => image.name = basename(&image.name),
            DebugImage::Symbolic(image) => {
                image.name = basename(&image.name);
                image.debug_file = image.debug_file.take().map(|value| basename(&value));
            }
            DebugImage::Wasm(image) => {
                image.name = basename(&image.name);
                image.debug_file = image.debug_file.take().map(|value| basename(&value));
                image.code_file = basename(&image.code_file);
            }
            DebugImage::Proguard(_) => {}
        }
    }
    Some(event)
}

#[cfg(test)]
mod tests {
    use sentry::protocol::{Request, User};

    use super::*;

    #[test]
    fn text_loses_paths_urls_and_credentials() {
        let scrubbed = scrub_text(&format!(
            "open C:\\Users\\Pakito\\Comics\\page 01.png failed; see https://example.com/x?k=1 \
             or /home/pakito/secret.cbz, mail pakito@example.com, key {}-1234567890abcdef, \
             from 192.168.1.20, said \"the page text itself\", \
             at=(C:\\Users\\Pakito\\page 01.png)",
            "sk"
        ));
        for gone in [
            "Pakito",
            "page 01",
            "example.com",
            "pakito",
            "sk-1234",
            "192.168",
            "01.png",
            "page text",
        ] {
            assert!(!scrubbed.contains(gone), "{gone} survived in {scrubbed}");
        }
        assert!(scrubbed.contains("failed"));
    }

    #[test]
    fn event_loses_user_request_extra_and_keeps_stack() {
        let mut event = Event {
            message: Some("boom at C:\\Users\\Pakito\\page.png".into()),
            user: Some(User {
                id: Some("machine-id".into()),
                email: Some("pakito@example.com".into()),
                ..Default::default()
            }),
            request: Some(Request {
                url: "https://example.com/page".parse().ok(),
                ..Default::default()
            }),
            ..Default::default()
        };
        event.extra.insert("page".into(), "text".into());
        event.tags.insert("event.process".into(), "rust".into());
        event.tags.insert("project".into(), "Secret Title".into());
        event.exception = Values::from(vec![Exception {
            ty: "Panic".into(),
            value: Some("at /home/pakito/page.png".into()),
            stacktrace: Some(Stacktrace {
                frames: vec![Frame {
                    function: Some("koharu::run".into()),
                    filename: Some("C:\\Users\\Pakito\\src\\main.rs".into()),
                    abs_path: Some("C:\\Users\\Pakito\\src\\main.rs".into()),
                    context_line: Some("let page = secret;".into()),
                    ..Default::default()
                }],
                ..Default::default()
            }),
            ..Default::default()
        }]);

        let event = scrub_event(event).expect("kept");
        assert!(event.user.is_none());
        assert!(event.request.is_none());
        assert!(event.extra.is_empty());
        assert_eq!(event.tags.len(), 1);
        assert!(!event.message.expect("message").contains("Pakito"));
        let frame = &event.exception[0]
            .stacktrace
            .as_ref()
            .expect("stack")
            .frames[0];
        assert_eq!(frame.filename.as_deref(), Some("main.rs"));
        assert!(frame.abs_path.is_none());
        assert!(frame.context_line.is_none());
    }

    #[test]
    fn breadcrumbs_keep_only_known_events_without_urls() {
        let navigation = Breadcrumb {
            category: Some("tauri".into()),
            message: Some("webview.navigation".into()),
            data: [("url".into(), "tauri://localhost/secret".into())]
                .into_iter()
                .collect(),
            ..Default::default()
        };
        assert!(scrub_breadcrumb(navigation).is_none());

        let focus = Breadcrumb {
            category: Some("tauri".into()),
            message: Some("window.focus".into()),
            data: [
                ("label".into(), "main".into()),
                ("title".into(), "Secret Title".into()),
                ("url".into(), "tauri://localhost/".into()),
            ]
            .into_iter()
            .collect(),
            ..Default::default()
        };
        let focus = scrub_breadcrumb(focus).expect("kept");
        assert_eq!(focus.data.len(), 1);
        assert_eq!(focus.data["label"], Value::from("main"));

        let log = Breadcrumb {
            category: Some("koharu_pipeline".into()),
            message: Some("translated the page text".into()),
            ..Default::default()
        };
        assert!(scrub_breadcrumb(log).is_none());
    }
}
