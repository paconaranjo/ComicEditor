use sentry::ClientOptions;

/// Starts Sentry, but only with both consent and ComicEditor's own DSN:
/// the user turned crash reports on in Options (off by default, in
/// `config.toml`'s `[privacy]`), and `COMICEDITOR_SENTRY_DSN` was
/// compiled in. Without either, nothing is initialized and nothing is
/// sent; a build carrying upstream's `SENTRY_DSN` reports nowhere.
///
/// A consented report is a scrubbed error event only: no screenshot or
/// replay, no native dump, no logs, traces, sessions, or user, and no
/// paths or page content (`koharu_sentry`'s scrub). Consent is re-read
/// before every send, so turning reports off stops the running session
/// at once; turning them on applies from the next start, which is when
/// this runs, before the async runtime so threads share the main hub.
pub fn initialize() -> Option<sentry::ClientInitGuard> {
    if !koharu_config::PrivacyConfig::consented() {
        return None;
    }
    let dsn = koharu_sentry::own_dsn()?;
    let mut options = ClientOptions::new()
        .maybe_release(sentry::release_name!())
        .send_default_pii(false)
        .sample_rate(1.0)
        .traces_sample_rate(0.0)
        .auto_session_tracking(false)
        .max_breadcrumbs(50)
        .before_breadcrumb(koharu_sentry::scrub_breadcrumb)
        .before_send(|event| {
            koharu_config::PrivacyConfig::consented()
                .then(|| koharu_sentry::scrub_event(event))
                .flatten()
        })
        .transport(koharu_sentry::Transport)
        .add_integration(koharu_sentry::Sentry::new(
            koharu_sentry::BreadcrumbOptions {
                // Navigation and page-load crumbs carry URLs; the scrub
                // would drop them, so they are not collected either.
                webview: koharu_sentry::EventFilter::None,
                ..Default::default()
            },
        ));
    options.dsn = Some(dsn);
    Some(sentry::init(options))
}
