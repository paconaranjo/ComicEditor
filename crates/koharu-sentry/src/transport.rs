//! Not upstream: Sentry's default transport behind a final gate. Consent
//! is re-read for every envelope, so turning reports off in Options stops
//! sending at once, in the running session too. Only scrubbed error
//! events (and the SDK's own client reports, which are counts) go out:
//! attachments, screenshots, replays, sessions, transactions, logs, and
//! metrics are dropped here whatever produced them. An interface event
//! gets back the source maps' debug images it was parsed without, with
//! their file paths reduced to names by the scrub.

use std::{sync::Arc, time::Duration};

use sentry::{
    Envelope, TransportFactory, TransportOptions, protocol::EnvelopeItem,
    transports::DefaultTransportFactory,
};

use crate::{browser, scrub::scrub_event};

/// Sentry's default transport, gated and scrubbed. Set it as the
/// client's transport.
#[derive(Debug, Default)]
pub struct Transport;

impl TransportFactory for Transport {
    fn create_transport_with_options(
        &self,
        options: TransportOptions,
    ) -> Arc<dyn sentry::Transport> {
        Arc::new(Gated(
            DefaultTransportFactory.create_transport_with_options(options),
        ))
    }
}

struct Gated(Arc<dyn sentry::Transport>);

/// The envelope as it may leave, or nothing when consent is off or no
/// item in it may go.
fn gated(consented: bool, envelope: Envelope) -> Option<Envelope> {
    if !consented {
        return None;
    }
    let envelope = browser::restore(envelope);
    let mut out = Envelope::new().with_headers(envelope.headers().clone());
    let mut kept = false;
    for item in envelope.into_items() {
        match item {
            EnvelopeItem::Event(event) => {
                if let Some(event) = scrub_event(*event) {
                    out.add_item(EnvelopeItem::Event(Box::new(event)));
                    kept = true;
                }
            }
            EnvelopeItem::ClientReport(report) => {
                out.add_item(EnvelopeItem::ClientReport(report));
                kept = true;
            }
            _ => {}
        }
    }
    kept.then_some(out)
}

impl sentry::Transport for Gated {
    fn send_envelope(&self, envelope: Envelope) {
        if let Some(envelope) = gated(koharu_config::PrivacyConfig::consented(), envelope) {
            self.0.send_envelope(envelope);
        }
    }

    fn flush(&self, timeout: Duration) -> bool {
        self.0.flush(timeout)
    }

    fn shutdown(&self, timeout: Duration) -> bool {
        self.0.shutdown(timeout)
    }
}

#[cfg(test)]
mod tests {
    use sentry::protocol::{Attachment, Event};

    use super::*;

    fn envelope() -> Envelope {
        let mut envelope = Envelope::new();
        envelope.add_item(Attachment {
            buffer: b"screenshot".to_vec(),
            filename: "screenshot.jpg".into(),
            ..Default::default()
        });
        envelope.add_item(Event {
            message: Some("boom".into()),
            ..Default::default()
        });
        envelope
    }

    #[test]
    fn nothing_leaves_without_consent() {
        assert!(gated(false, envelope()).is_none());
    }

    #[test]
    fn attachments_never_leave() {
        let envelope = gated(true, envelope()).expect("the event goes");
        let items = envelope.items().collect::<Vec<_>>();
        assert_eq!(items.len(), 1);
        assert!(matches!(items[0], EnvelopeItem::Event(_)));
    }
}
