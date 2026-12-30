//! The Photoshop bridge: a local HTTP service the UXP panel in
//! `photoshop-uxp/` talks to. It lists the open project's pages, hands one
//! page out as the same editable PSD the export writes, and serves each
//! block's text, style, and frame so the panel can bring ComicEditor's
//! changes into the PSD open in Photoshop. The panel can also send back
//! what changed there — text and review marks, style, and position —
//! against the snapshot it took when the page was opened or last synced:
//! a block both sides changed the same way stops as a conflict for a
//! per-block choice, and a locked block is never overwritten.
//!
//! It listens on 127.0.0.1 only. The panel pairs once per ComicEditor run
//! with the six-digit code Options → Servers shows, and gets a session
//! token it sends from then on. Every request must also carry the panel's
//! own header, which a web page cannot add without a CORS preflight this
//! service never answers, and a loopback `Host`, as the MCP server asks.

use std::{
    collections::{HashMap, HashSet},
    net::Ipv4Addr,
    str::FromStr as _,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use koharu_psd::Labels;
use koharu_scene::{Align, Block, Direction, Edit, LayerId, Op, PageId, Text};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use specta::Type;
use tauri::State as TauriState;
use uuid::Uuid;

use crate::{app::App, commands};

/// The bridge's port, fixed so the panel's manifest can name the one
/// address it may reach. The MCP server's is 7878.
pub const PORT: u16 = 7879;

/// Wrong codes allowed before the code changes under the guesser.
const MAX_FAILURES: u8 = 5;

/// Wrong codes allowed with no wait, so a typing slip or two stays painless.
const FREE_FAILURES: u32 = 2;

/// Wrong codes allowed in one run before pairing blocks until the user
/// resets it from Options → Servers (or restarts ComicEditor).
const MAX_TOTAL_FAILURES: u32 = 20;

/// How long pairing rests after `failures` wrong codes since the last
/// pairing: nothing
/// for the first two, then a wait that grows to a five-minute cap, so
/// guessing the six digits stops being practical long before the block.
fn cooldown(failures: u32) -> Duration {
    let seconds = match failures {
        0..=FREE_FAILURES => 0,
        3 => 5,
        4 => 15,
        5 => 30,
        6 => 60,
        7 => 120,
        _ => 300,
    };
    Duration::from_secs(seconds)
}

/// What one pairing attempt got.
enum Pairing {
    /// The code was right; the panel's session token.
    Paired(String),
    /// The code was wrong.
    Wrong,
    /// Too many wrong codes lately; seconds before the next attempt counts.
    Cooling(u64),
    /// The run's wrong codes ran out; pairing stays blocked until the user
    /// resets it from Options → Servers or restarts ComicEditor.
    Blocked,
}

/// What Options → Servers shows: where the panel connects, the code it
/// pairs with this run, and whether it already has.
#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BridgeInfo {
    pub port: u16,
    pub code: String,
    pub paired: bool,
    pub blocked: bool,
}

/// The bridge's pairing state for this run.
#[derive(Default)]
pub struct Bridge {
    inner: Mutex<Inner>,
}

struct Inner {
    code: String,
    token: Option<String>,
    /// Wrong codes in a row, for changing the code under a guesser.
    failures: u8,
    /// Wrong codes since the last pairing or reset, for the block.
    total_failures: u32,
    /// When the next pairing attempt counts again.
    rests_until: Option<Instant>,
    blocked: bool,
}

impl Default for Inner {
    fn default() -> Self {
        Self {
            code: new_code(),
            token: None,
            failures: 0,
            total_failures: 0,
            rests_until: None,
            blocked: false,
        }
    }
}

impl Bridge {
    pub fn info(&self) -> BridgeInfo {
        let inner = self.inner.lock();
        BridgeInfo {
            port: PORT,
            code: inner.code.clone(),
            paired: inner.token.is_some(),
            blocked: inner.blocked,
        }
    }

    /// Pairs the panel that knows `code`. A right code changes at once, so
    /// the one shown pairs one panel; five wrong ones change it too, waits
    /// grow after the first two wrong ones, and twenty wrong ones in a run
    /// block pairing until the user resets it. Attempts during a wait or
    /// the block count for nothing and do not stretch either.
    fn pair(&self, code: &str) -> Pairing {
        self.pair_at(code, Instant::now())
    }

    fn pair_at(&self, code: &str, now: Instant) -> Pairing {
        let mut inner = self.inner.lock();
        if inner.blocked {
            return Pairing::Blocked;
        }
        if let Some(until) = inner.rests_until {
            if now < until {
                let seconds = (until - now).as_secs().max(1);
                return Pairing::Cooling(seconds);
            }
            inner.rests_until = None;
        }
        if code == inner.code {
            let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
            inner.token = Some(token.clone());
            inner.code = new_code();
            inner.failures = 0;
            inner.total_failures = 0;
            return Pairing::Paired(token);
        }
        inner.failures += 1;
        inner.total_failures += 1;
        if inner.failures >= MAX_FAILURES {
            inner.code = new_code();
            inner.failures = 0;
        }
        if inner.total_failures >= MAX_TOTAL_FAILURES {
            inner.blocked = true;
            inner.rests_until = None;
            return Pairing::Blocked;
        }
        let rest = cooldown(inner.total_failures);
        if !rest.is_zero() {
            inner.rests_until = Some(now + rest);
        }
        Pairing::Wrong
    }

    /// Unpairs the panel and starts pairing over: the session token stops
    /// working at once, the code changes, and waits and the block clear.
    /// This is also how a blocked pairing unblocks without a restart.
    fn reset(&self) -> BridgeInfo {
        let mut inner = self.inner.lock();
        inner.token = None;
        inner.code = new_code();
        inner.failures = 0;
        inner.total_failures = 0;
        inner.rests_until = None;
        inner.blocked = false;
        BridgeInfo {
            port: PORT,
            code: inner.code.clone(),
            paired: false,
            blocked: false,
        }
    }

    fn accepts(&self, token: &str) -> bool {
        self.inner
            .lock()
            .token
            .as_deref()
            .is_some_and(|held| held == token)
    }
}

fn new_code() -> String {
    let bytes = Uuid::new_v4().into_bytes();
    let number = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) % 1_000_000;
    format!("{number:06}")
}

/// Where the Photoshop panel connects and the code it pairs with.
#[tauri::command]
#[specta::specta]
pub fn get_photoshop_bridge(app: TauriState<'_, Arc<App>>) -> BridgeInfo {
    app.photoshop.info()
}

/// Unpairs the Photoshop panel, gives pairing a fresh code, and clears
/// any wait or block wrong codes earned.
#[tauri::command]
#[specta::specta]
pub fn reset_photoshop_bridge(app: TauriState<'_, Arc<App>>) -> BridgeInfo {
    app.photoshop.reset()
}

/// Serves the bridge until the app ends. A port already taken is only
/// logged: the editor works without Photoshop, and Options still shows
/// the code for the next run.
pub fn serve(app: Arc<App>) {
    tauri::async_runtime::spawn(async move {
        let listener = match tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, PORT)).await {
            Ok(listener) => listener,
            Err(error) => {
                tracing::warn!("couldn't serve the Photoshop bridge on port {PORT}: {error}");
                return;
            }
        };
        let router = Router::new()
            .route("/v1/health", get(health))
            .route("/v1/pair", post(pair))
            .route("/v1/project", get(project))
            .route("/v1/pages/{page}", get(page))
            .route("/v1/pages/{page}/send", post(send))
            .route("/v1/pages/{page}/thumbnail", get(thumbnail))
            .route("/v1/pages/{page}/psd", get(psd))
            .with_state(app);
        if let Err(error) = axum::serve(listener, router).await {
            tracing::warn!("the Photoshop bridge stopped: {error}");
        }
    });
}

type Answer = std::result::Result<Response, Response>;

fn fail(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

/// Refuses anything that is not the panel on this machine: a loopback
/// `Host` and the panel's header, which a browser page cannot send
/// without a preflight.
fn guard(headers: &HeaderMap) -> Answer {
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if host != format!("127.0.0.1:{PORT}") && host != format!("localhost:{PORT}") {
        return Err(fail(StatusCode::FORBIDDEN, "host no permitido"));
    }
    if headers
        .get("x-comiceditor-plugin")
        .and_then(|value| value.to_str().ok())
        != Some("1")
    {
        return Err(fail(StatusCode::FORBIDDEN, "falta la cabecera del panel"));
    }
    Ok(Json(json!({})).into_response())
}

/// `guard`, and the session token pairing gave the panel.
fn authorized(app: &App, headers: &HeaderMap) -> Answer {
    guard(headers)?;
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or_default();
    if !app.photoshop.accepts(token) {
        return Err(fail(
            StatusCode::UNAUTHORIZED,
            "el emparejamiento ya no vale; escribe el código nuevo de ComicEditor",
        ));
    }
    Ok(Json(json!({})).into_response())
}

async fn health(State(app): State<Arc<App>>, headers: HeaderMap) -> Response {
    if let Err(response) = guard(&headers) {
        return response;
    }
    Json(json!({
        "ok": true,
        "app": "ComicEditor",
        "protocol": 1,
        "paired": app.photoshop.info().paired,
        "projectOpen": app.project.lock().is_some(),
    }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    code: String,
}

async fn pair(State(app): State<Arc<App>>, headers: HeaderMap, Json(pair): Json<Pair>) -> Response {
    if let Err(response) = guard(&headers) {
        return response;
    }
    match app.photoshop.pair(pair.code.trim()) {
        Pairing::Paired(token) => Json(json!({ "token": token })).into_response(),
        Pairing::Wrong => fail(
            StatusCode::UNAUTHORIZED,
            "código incorrecto; mira el código actual en ComicEditor",
        ),
        Pairing::Cooling(seconds) => (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "error": format!(
                    "demasiados códigos incorrectos; espera {seconds} s y vuelve a intentarlo"
                ),
                "retryAfterSeconds": seconds,
            })),
        )
            .into_response(),
        Pairing::Blocked => fail(
            StatusCode::TOO_MANY_REQUESTS,
            "emparejamiento bloqueado por demasiados códigos incorrectos; \
             desbloquéalo en ComicEditor, en Opciones → Servidores",
        ),
    }
}

/// The open project's name and session, or the answer when none is open.
fn open(app: &App) -> std::result::Result<(String, Arc<Mutex<koharu_scene::Session>>), Response> {
    app.project
        .lock()
        .as_ref()
        .map(|project| (project.name.clone(), Arc::clone(&project.session)))
        .ok_or_else(|| fail(StatusCode::CONFLICT, "no hay ningún proyecto abierto"))
}

/// A block's review state, as the editor's colours name it: approved wins,
/// then protected, doubtful, translated, and pending without OCR.
fn status(block: &Block, locked: bool) -> &'static str {
    let translated = block
        .translation
        .as_ref()
        .is_some_and(|text| !text.content.text().trim().is_empty());
    if block.approved && translated {
        "approved"
    } else if locked {
        "protected"
    } else if block.doubtful
        || (translated
            && block.translation.as_ref().is_some_and(|text| {
                text.content.text().trim() == block.source.content.text().trim()
            }))
    {
        "doubtful"
    } else if translated {
        "translated"
    } else if block.source.content.text().trim().is_empty() {
        "pending"
    } else {
        "untranslated"
    }
}

/// A page's state from its blocks': the least finished one a reviewer
/// still has to look at, so the panel's dot never claims more than that.
fn page_status(statuses: &[&str]) -> &'static str {
    for wanted in [
        "untranslated",
        "doubtful",
        "pending",
        "translated",
        "protected",
    ] {
        if statuses.contains(&wanted) {
            return wanted;
        }
    }
    if statuses.is_empty() {
        "pending"
    } else {
        "approved"
    }
}

async fn project(State(app): State<Arc<App>>, headers: HeaderMap) -> Response {
    if let Err(response) = authorized(&app, &headers) {
        return response;
    }
    let (name, session) = match open(&app) {
        Ok(open) => open,
        Err(response) => return response,
    };
    let session = session.lock();
    let project = session.project();
    let mut pages = Vec::new();
    for (index, page) in project.pages().enumerate() {
        let blocks = match project.blocks(page.id) {
            Ok(blocks) => blocks,
            Err(error) => return fail(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
        };
        let statuses: Vec<&str> = blocks
            .iter()
            .map(|(id, block)| {
                status(
                    block,
                    project
                        .layer(*id)
                        .map(|layer| layer.locked)
                        .unwrap_or(false),
                )
            })
            .collect();
        let count = |wanted: &str| statuses.iter().filter(|held| **held == wanted).count();
        pages.push(json!({
            "id": page.id.to_string(),
            "number": index + 1,
            "name": page.name,
            "width": page.size.width,
            "height": page.size.height,
            "texts": statuses.len(),
            "translated": blocks
                .iter()
                .filter(|(_, block)| {
                    block
                        .translation
                        .as_ref()
                        .is_some_and(|text| !text.content.text().trim().is_empty())
                })
                .count(),
            "approved": count("approved"),
            "doubtful": count("doubtful"),
            "status": page_status(&statuses),
        }));
    }
    Json(json!({
        "project": { "id": project.id().to_string(), "name": name },
        "pages": pages,
        // Style profiles are defined in ComicEditor and shared from here
        // once they exist as project data; the panel shows the section
        // empty until then rather than inventing its own copies.
        "profiles": [],
    }))
    .into_response()
}

/// A translation's style as the panel applies it in Photoshop: the family
/// by name (the panel finds the installed face), size in page pixels, fill
/// as 0–255 RGB, and the paragraph values. Span-level marks stay in
/// ComicEditor; this is the block's base style.
fn style_json(text: &Text) -> Value {
    let chars = &text.style.chars;
    json!({
        "family": chars.family,
        "weight": chars.weight,
        "italic": chars.italic,
        "size": chars.size,
        "fill": chars.fill.map(|fill| {
            fill.0[..3].iter().map(|part| (part.clamp(0.0, 1.0) * 255.0).round() as u8).collect::<Vec<_>>()
        }),
        "tracking": chars.tracking,
        "align": match text.style.align {
            Some(Align::Start) => Some("start"),
            Some(Align::Center) => Some("center"),
            Some(Align::End) => Some("end"),
            Some(Align::Justify) => Some("justify"),
            None => None,
        },
        "lineHeight": text.style.line_height,
        "direction": match text.direction {
            Direction::Horizontal => "horizontal",
            Direction::Vertical => "vertical",
        },
    })
}

/// Where a translation's frame lies on the page, for the panel to move its
/// layer by the change since the PSD was opened. Point text has no frame.
fn frame_json(text: &Text) -> Value {
    match text.bounds() {
        Some(bounds) => json!({
            "x": bounds.x0,
            "y": bounds.y0,
            "width": bounds.width(),
            "height": bounds.height(),
        }),
        None => Value::Null,
    }
}

fn page_id(raw: &str) -> std::result::Result<PageId, Response> {
    PageId::from_str(raw).map_err(|_| fail(StatusCode::BAD_REQUEST, "página no válida"))
}

/// One page's blocks in reading order, numbered as the editor numbers
/// them, with the stable id each keeps when the order changes.
async fn page(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(raw): Path<String>,
) -> Response {
    if let Err(response) = authorized(&app, &headers) {
        return response;
    }
    let page = match page_id(&raw) {
        Ok(page) => page,
        Err(response) => return response,
    };
    let (_, session) = match open(&app) {
        Ok(open) => open,
        Err(response) => return response,
    };
    let session = session.lock();
    let project = session.project();
    let (numbering, blocks) = match (project.numbering(page), project.blocks(page)) {
        (Ok(numbering), Ok(blocks)) => (numbering, blocks),
        _ => return fail(StatusCode::NOT_FOUND, "esa página no está en el proyecto"),
    };
    let blocks: Vec<Value> = blocks
        .iter()
        .map(|(id, block)| {
            let locked = project
                .layer(*id)
                .map(|layer| layer.locked)
                .unwrap_or(false);
            json!({
                "id": id.to_string(),
                "number": numbering.get(id),
                "status": status(block, locked),
                "approved": block.approved,
                "doubtful": block.doubtful,
                "locked": locked,
                "source": block.source.content.text(),
                "translation": block
                    .translation
                    .as_ref()
                    .map(|text| text.content.text().to_owned()),
                "style": block.translation.as_ref().map(style_json),
                "frame": block.translation.as_ref().map(frame_json),
            })
        })
        .collect();
    Json(json!({ "id": page.to_string(), "blocks": blocks })).into_response()
}

/// A block's base style as the panel reads and writes it, the same shape
/// `style_json` serves. `font` is the installed face's PostScript name,
/// which only the panel knows; it is never written back as the family.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StyleIn {
    #[serde(default)]
    family: Option<String>,
    #[serde(default)]
    font: Option<String>,
    #[serde(default)]
    weight: Option<u16>,
    #[serde(default)]
    italic: Option<bool>,
    #[serde(default)]
    size: Option<f64>,
    #[serde(default)]
    fill: Option<[u8; 3]>,
    #[serde(default)]
    tracking: Option<f64>,
    #[serde(default)]
    align: Option<String>,
    #[serde(default)]
    line_height: Option<f64>,
    #[serde(default)]
    direction: Option<String>,
}

/// Where a translation's frame lies on the page, as `frame_json` serves it.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct FrameIn {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// One block as it was when the panel last synced, or as ComicEditor holds
/// it now: the two sides a send is compared against.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Snapshot {
    #[serde(default)]
    translation: Option<String>,
    #[serde(default)]
    approved: bool,
    #[serde(default)]
    locked: bool,
    #[serde(default)]
    style: Option<StyleIn>,
    #[serde(default)]
    frame: Option<FrameIn>,
}

/// How far the panel moved a block's layer in Photoshop since the snapshot.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct MoveBy {
    dx: f64,
    dy: f64,
}

/// One block as Photoshop holds it now.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Current {
    #[serde(default)]
    translation: Option<String>,
    #[serde(default)]
    approved: bool,
    #[serde(default)]
    locked: bool,
    #[serde(default)]
    style: Option<StyleIn>,
    #[serde(default)]
    move_by: Option<MoveBy>,
}

/// Which «Cambios por aplicar» categories a send carries.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Categories {
    #[serde(default = "yes")]
    texts: bool,
    #[serde(default = "yes")]
    styles: bool,
    #[serde(default = "yes")]
    position: bool,
}

impl Default for Categories {
    fn default() -> Self {
        Self {
            texts: true,
            styles: true,
            position: true,
        }
    }
}

fn yes() -> bool {
    true
}

/// One block of a send: its stable id, the snapshot both sides started
/// from, what Photoshop holds now, and whether the user already chose
/// Photoshop for it in a conflict.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SendBlock {
    id: String,
    base: Snapshot,
    current: Current,
    #[serde(default)]
    force: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Send {
    #[serde(default)]
    categories: Categories,
    blocks: Vec<SendBlock>,
}

fn style_in(text: &Text) -> StyleIn {
    let chars = &text.style.chars;
    StyleIn {
        family: chars.family.clone(),
        font: None,
        weight: chars.weight,
        italic: chars.italic,
        size: chars.size,
        fill: chars.fill.map(|fill| {
            let part = |value: f32| (value.clamp(0.0, 1.0) * 255.0).round() as u8;
            [part(fill.0[0]), part(fill.0[1]), part(fill.0[2])]
        }),
        tracking: chars.tracking,
        align: match text.style.align {
            Some(Align::Start) => Some("start".to_owned()),
            Some(Align::Center) => Some("center".to_owned()),
            Some(Align::End) => Some("end".to_owned()),
            Some(Align::Justify) => Some("justify".to_owned()),
            None => None,
        },
        line_height: text.style.line_height,
        direction: Some(
            match text.direction {
                Direction::Horizontal => "horizontal",
                Direction::Vertical => "vertical",
            }
            .to_owned(),
        ),
    }
}

fn frame_in(text: &Text) -> Option<FrameIn> {
    text.bounds().map(|bounds| FrameIn {
        x: bounds.x0,
        y: bounds.y0,
        width: bounds.width(),
        height: bounds.height(),
    })
}

fn style_value(style: &StyleIn) -> Value {
    json!({
        "family": style.family,
        "font": style.font,
        "weight": style.weight,
        "italic": style.italic,
        "size": style.size,
        "fill": style.fill,
        "tracking": style.tracking,
        "align": style.align,
        "lineHeight": style.line_height,
        "direction": style.direction,
    })
}

fn frame_value(frame: Option<FrameIn>) -> Value {
    match frame {
        Some(frame) => json!({
            "x": frame.x,
            "y": frame.y,
            "width": frame.width,
            "height": frame.height,
        }),
        None => Value::Null,
    }
}

fn snapshot_value(snapshot: &Snapshot) -> Value {
    json!({
        "translation": snapshot.translation,
        "approved": snapshot.approved,
        "locked": snapshot.locked,
        "style": snapshot.style.as_ref().map(style_value),
        "frame": frame_value(snapshot.frame),
    })
}

fn current_value(current: &Current) -> Value {
    json!({
        "translation": current.translation,
        "approved": current.approved,
        "locked": current.locked,
        "style": current.style.as_ref().map(style_value),
        "moveBy": current.move_by.map(|moved| json!({ "dx": moved.dx, "dy": moved.dy })),
    })
}

/// A text as sends compare it: Photoshop's carriage returns are line
/// breaks, and the air at either end is not a change.
fn plain(text: Option<&String>) -> String {
    text.map(|text| text.replace("\r\n", "\n").replace('\r', "\n"))
        .unwrap_or_default()
        .trim()
        .to_owned()
}

fn near(a: Option<f64>, b: Option<f64>, tolerance: f64) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => (a - b).abs() <= tolerance,
        _ => false,
    }
}

fn family_key(name: &str) -> String {
    name.chars()
        .filter(|held| held.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// The style fields `other` holds differently from `base`, within what
/// Photoshop round-trips: a size or tracking a hair off, an unset
/// alignment read back as start, and a family found by its face's
/// PostScript name are not changes. A field `other` cannot read is never
/// a change, so sending never clears what Photoshop did not show.
fn style_changes(base: Option<&StyleIn>, other: Option<&StyleIn>) -> Vec<&'static str> {
    let Some(other) = other else {
        return Vec::new();
    };
    let empty = StyleIn::default();
    let base = base.unwrap_or(&empty);
    let mut changed = Vec::new();
    let family = other.family.as_deref().map(family_key);
    let font = other.font.as_deref().map(family_key);
    let was = base.family.as_deref().map(family_key);
    if family.is_some() && family != was && font != was {
        changed.push("family");
    }
    if other.weight.is_some()
        && base
            .weight
            .is_none_or(|was| (i32::from(other.weight.unwrap()) - i32::from(was)).abs() > 50)
    {
        changed.push("weight");
    }
    if other.italic.is_some() && other.italic.unwrap_or(false) != base.italic.unwrap_or(false) {
        changed.push("italic");
    }
    if other.size.is_some() && !near(base.size, other.size, 0.5) {
        changed.push("size");
    }
    if other.fill.is_some() && other.fill != base.fill {
        changed.push("fill");
    }
    if other.tracking.is_some() && !near(Some(base.tracking.unwrap_or(0.0)), other.tracking, 1.0) {
        changed.push("tracking");
    }
    let vertical = base.direction.as_deref() == Some("vertical")
        || other.direction.as_deref() == Some("vertical");
    if !vertical
        && other.align.is_some()
        && other.align.as_deref() != Some(base.align.as_deref().unwrap_or("start"))
    {
        changed.push("align");
    }
    if other.line_height.is_some() && !near(base.line_height, other.line_height, 0.02) {
        changed.push("lineHeight");
    }
    changed
}

fn frame_moved(base: Option<FrameIn>, other: Option<FrameIn>) -> bool {
    match (base, other) {
        (None, None) => false,
        (Some(base), Some(other)) => {
            (base.x - other.x).abs() > 0.5
                || (base.y - other.y).abs() > 0.5
                || (base.width - other.width).abs() > 0.5
                || (base.height - other.height).abs() > 0.5
        }
        _ => true,
    }
}

/// What one sent block becomes: the ops applying it, or the categories it
/// conflicts in, which stop it whole for the user's choice.
struct Planned {
    ops: Vec<Op>,
    conflict: Vec<&'static str>,
    locked: bool,
}

fn plan(
    id: LayerId,
    sent: &SendBlock,
    held: &Snapshot,
    held_locked_at: Option<LayerId>,
    categories: Categories,
    has_translation: bool,
) -> Planned {
    let (base, current) = (&sent.base, &sent.current);
    let (base_text, current_text, held_text) = (
        plain(base.translation.as_ref()),
        plain(current.translation.as_ref()),
        plain(held.translation.as_ref()),
    );
    let text_sent = current_text != base_text;
    // A text rewritten in Photoshop is no longer the approved one, unless
    // the ✓ was put there with it; the panel renames the layer afterwards
    // so the mark and ComicEditor agree again.
    let approved = if text_sent && current.approved == base.approved {
        false
    } else {
        current.approved
    };
    let approved_sent = approved != base.approved;
    let locked_sent = current.locked != base.locked;
    let texts_sent = text_sent || approved_sent || locked_sent;
    let texts_conflict = (text_sent && held_text != base_text && current_text != held_text)
        || (approved_sent && held.approved != base.approved && approved != held.approved)
        || (locked_sent && held.locked != base.locked && current.locked != held.locked);

    let style_sent = style_changes(base.style.as_ref(), current.style.as_ref());
    let style_held = style_changes(base.style.as_ref(), held.style.as_ref());
    let style_apart = style_changes(held.style.as_ref(), current.style.as_ref());
    let styles_conflict = style_sent
        .iter()
        .any(|field| style_held.contains(field) && style_apart.contains(field));

    let moved = current.move_by.unwrap_or_default();
    let position_sent = moved.dx.abs() > 0.5 || moved.dy.abs() > 0.5;
    let landed = base.frame.map(|frame| FrameIn {
        x: frame.x + moved.dx,
        y: frame.y + moved.dy,
        ..frame
    });
    let position_already = position_sent && !frame_moved(landed, held.frame);
    let position_conflict =
        position_sent && frame_moved(base.frame, held.frame) && !position_already;

    let mut conflict = Vec::new();
    if categories.texts && texts_conflict {
        conflict.push("texts");
    }
    if categories.styles && styles_conflict {
        conflict.push("styles");
    }
    if categories.position && position_conflict {
        conflict.push("position");
    }

    // A locked block is never overwritten from Photoshop. Taking the 🔒
    // off its layer is the one deliberate way through, and only in the
    // texts category that carries the marks.
    let unlocking = categories.texts && base.locked && !current.locked;
    let sent_any = (categories.texts && texts_sent)
        || (categories.styles && !style_sent.is_empty())
        || (categories.position && position_sent);
    // A lock on a folder above the block is not the panel's to take off.
    let locked = sent_any && held_locked_at.is_some_and(|locked| locked != id || !unlocking);
    if locked && conflict.is_empty() {
        if categories.texts && texts_sent {
            conflict.push("texts");
        }
        if categories.styles && !style_sent.is_empty() {
            conflict.push("styles");
        }
        if categories.position && position_sent {
            conflict.push("position");
        }
    }
    if !conflict.is_empty() && (!sent.force || locked) {
        return Planned {
            ops: Vec::new(),
            conflict,
            locked,
        };
    }

    let mut ops = Vec::new();
    if unlocking && held.locked {
        ops.push(Op::UpdateLayer {
            layer: id.into(),
            patch: json!({ "locked": false }),
        });
    }
    let writes_text = categories.texts && text_sent && current_text != held_text;
    if writes_text {
        ops.push(Op::SetText {
            layer: id.into(),
            text: current_text,
        });
    }
    // Style and position live on the translation; without one, and no text
    // arriving to make one, there is nothing to put them on — a transform
    // would move the source instead.
    if has_translation || writes_text {
        if categories.styles
            && let Some(style) = &current.style
        {
            let mut chars = serde_json::Map::new();
            for field in style_sent
                .iter()
                .filter(|field| style_apart.contains(field))
            {
                match *field {
                    "family" => {
                        chars.insert("family".into(), json!(style.family));
                    }
                    "weight" => {
                        chars.insert("weight".into(), json!(style.weight));
                    }
                    "italic" => {
                        chars.insert("italic".into(), json!(style.italic));
                    }
                    "size" => {
                        chars.insert("size".into(), json!(style.size));
                    }
                    "fill" => {
                        let fill = style.fill.unwrap_or([0, 0, 0]);
                        let part = |value: u8| f64::from(value) / 255.0;
                        chars.insert(
                            "fill".into(),
                            json!([part(fill[0]), part(fill[1]), part(fill[2]), 1.0]),
                        );
                    }
                    "tracking" => {
                        chars.insert("tracking".into(), json!(style.tracking));
                    }
                    _ => {}
                }
            }
            let mut style_patch = serde_json::Map::new();
            if !chars.is_empty() {
                style_patch.insert("chars".into(), Value::Object(chars));
            }
            if style_sent.contains(&"align") && style_apart.contains(&"align") {
                style_patch.insert("align".into(), json!(style.align));
            }
            if style_sent.contains(&"lineHeight") && style_apart.contains(&"lineHeight") {
                style_patch.insert("line_height".into(), json!(style.line_height));
            }
            if !style_patch.is_empty() {
                ops.push(Op::UpdateLayer {
                    layer: id.into(),
                    patch: json!({ "translation": { "style": style_patch } }),
                });
            }
        }
        if categories.position && position_sent && !position_already {
            ops.push(Op::TransformLayer {
                layer: id.into(),
                transform: kurbo::Affine::translate((moved.dx, moved.dy)).into(),
            });
        }
    }
    if categories.texts {
        let mut patch = serde_json::Map::new();
        if approved != held.approved {
            patch.insert("approved".into(), json!(approved));
        }
        if current.locked != held.locked && !(unlocking && held.locked) {
            patch.insert("locked".into(), json!(current.locked));
        }
        if !patch.is_empty() {
            ops.push(Op::UpdateLayer {
                layer: id.into(),
                patch: Value::Object(patch),
            });
        }
    }
    Planned {
        ops,
        conflict: Vec::new(),
        locked: false,
    }
}

fn finite(value: Option<f64>) -> bool {
    value.is_none_or(f64::is_finite)
}

fn check(sent: &Send) -> std::result::Result<Vec<LayerId>, Response> {
    if sent.blocks.len() > 1000 {
        return Err(fail(
            StatusCode::BAD_REQUEST,
            "demasiados globos en un envío",
        ));
    }
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    for block in &sent.blocks {
        let id = Uuid::from_str(&block.id)
            .map(LayerId)
            .map_err(|_| fail(StatusCode::BAD_REQUEST, "globo no válido"))?;
        if !seen.insert(id) {
            return Err(fail(
                StatusCode::BAD_REQUEST,
                "un globo viene dos veces en el envío",
            ));
        }
        ids.push(id);
        for style in [&block.base.style, &block.current.style]
            .into_iter()
            .flatten()
        {
            let size_ok = style.size.is_none_or(|size| size > 0.0 && size <= 1000.0);
            let line_ok = style
                .line_height
                .is_none_or(|height| height > 0.0 && height <= 10.0);
            let align_ok = style
                .align
                .as_deref()
                .is_none_or(|align| matches!(align, "start" | "center" | "end" | "justify"));
            if !finite(style.size)
                || !finite(style.tracking)
                || !finite(style.line_height)
                || !size_ok
                || !line_ok
                || !align_ok
                || style.family.as_ref().is_some_and(|name| name.len() > 200)
            {
                return Err(fail(StatusCode::BAD_REQUEST, "estilo no válido"));
            }
        }
        let frame_ok = block.base.frame.is_none_or(|frame| {
            [frame.x, frame.y, frame.width, frame.height]
                .iter()
                .all(|value| value.is_finite() && value.abs() <= 1_000_000.0)
        });
        let move_ok = block.current.move_by.is_none_or(|moved| {
            moved.dx.is_finite()
                && moved.dy.is_finite()
                && moved.dx.abs() <= 100_000.0
                && moved.dy.abs() <= 100_000.0
        });
        let text_ok = [&block.base.translation, &block.current.translation]
            .into_iter()
            .flatten()
            .all(|text| text.len() <= 200_000);
        if !frame_ok || !move_ok || !text_ok {
            return Err(fail(StatusCode::BAD_REQUEST, "envío no válido"));
        }
    }
    Ok(ids)
}

/// What the panel changed in Photoshop, applied to the page's blocks in one
/// undo step. A block both sides changed, or a locked one, is not touched:
/// it comes back as a conflict for the panel to offer the choice, and
/// choosing Photoshop resends it with `force`.
async fn send(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    Json(sent): Json<Send>,
) -> Response {
    if let Err(response) = authorized(&app, &headers) {
        return response;
    }
    let page = match page_id(&raw) {
        Ok(page) => page,
        Err(response) => return response,
    };
    let ids = match check(&sent) {
        Ok(ids) => ids,
        Err(response) => return response,
    };
    let (_, session) = match open(&app) {
        Ok(open) => open,
        Err(response) => return response,
    };
    let mut session = session.lock();
    let project = session.project();
    let (numbering, blocks) = match (project.numbering(page), project.blocks(page)) {
        (Ok(numbering), Ok(blocks)) => (numbering, blocks),
        _ => return fail(StatusCode::NOT_FOUND, "esa página no está en el proyecto"),
    };
    let blocks: HashMap<LayerId, &Block> = blocks.into_iter().collect();
    let mut ops = Vec::new();
    let (mut applied, mut unchanged, mut missing, mut conflicts) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for (block, id) in sent.blocks.iter().zip(&ids) {
        let Some(held_block) = blocks.get(id) else {
            missing.push(block.id.clone());
            continue;
        };
        let held = Snapshot {
            translation: held_block
                .translation
                .as_ref()
                .map(|text| text.content.text().to_owned()),
            approved: held_block.approved,
            locked: project
                .layer(*id)
                .map(|layer| layer.locked)
                .unwrap_or(false),
            style: held_block.translation.as_ref().map(style_in),
            frame: held_block.translation.as_ref().and_then(frame_in),
        };
        let planned = plan(
            *id,
            block,
            &held,
            project.locked_at(*id),
            sent.categories,
            held_block.translation.is_some(),
        );
        if !planned.conflict.is_empty() {
            conflicts.push(json!({
                "id": block.id,
                "number": numbering.get(id),
                "categories": planned.conflict,
                "locked": planned.locked,
                "comicEditor": snapshot_value(&held),
                "photoshop": current_value(&block.current),
            }));
        } else if planned.ops.is_empty() {
            unchanged.push(block.id.clone());
        } else {
            applied.push(block.id.clone());
            ops.extend(planned.ops);
        }
    }
    if !ops.is_empty()
        && let Err(error) = session.apply(Edit {
            label: "photoshop_send".to_owned(),
            ops,
        })
    {
        return fail(StatusCode::CONFLICT, &error.to_string());
    }
    Json(json!({
        "applied": applied,
        "unchanged": unchanged,
        "missing": missing,
        "conflicts": conflicts,
    }))
    .into_response()
}

async fn thumbnail(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(raw): Path<String>,
) -> Response {
    if let Err(response) = authorized(&app, &headers) {
        return response;
    }
    let page = match page_id(&raw) {
        Ok(page) => page,
        Err(response) => return response,
    };
    let drawn = tokio::task::spawn_blocking(move || commands::pages::thumbnail(&app, page)).await;
    match drawn {
        Ok(Ok(bytes)) => ([(header::CONTENT_TYPE, "image/webp")], bytes).into_response(),
        Ok(Err(error)) => fail(StatusCode::INTERNAL_SERVER_ERROR, &format!("{error:#}")),
        Err(error) => fail(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
    }
}

/// The page as the editable PSD the export writes, for the panel to open
/// in Photoshop. Saving it there changes nothing here by itself; the panel
/// brings changes in by applying the page detail to its layers, and sends
/// Photoshop's changes back through `send`.
async fn psd(State(app): State<Arc<App>>, headers: HeaderMap, Path(raw): Path<String>) -> Response {
    if let Err(response) = authorized(&app, &headers) {
        return response;
    }
    let page = match page_id(&raw) {
        Ok(page) => page,
        Err(response) => return response,
    };
    let (_, session) = match open(&app) {
        Ok(open) => open,
        Err(response) => return response,
    };
    let renderer = app.renderer.clone();
    let written = tokio::task::spawn_blocking(move || {
        let labels = Labels {
            background: "Fondo".to_owned(),
            color: "Color".to_owned(),
            cleanup: "Limpieza".to_owned(),
            outline: "Contorno".to_owned(),
            panel: "Viñeta".to_owned(),
            balloon: "Globo".to_owned(),
            caption: "Cartela".to_owned(),
            sfx: "Onomatopeya".to_owned(),
            text: "Texto".to_owned(),
        };
        let session = session.lock();
        let color = crate::commands::reference::color_for(&session.project(), page)?;
        koharu_psd::export_with_color(&session, &renderer, page, &labels, color)
            .map_err(anyhow::Error::from)
    })
    .await;
    match written {
        Ok(Ok(bytes)) => {
            ([(header::CONTENT_TYPE, "image/vnd.adobe.photoshop")], bytes).into_response()
        }
        Ok(Err(error)) => fail(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
        Err(error) => fail(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_pairs_once_and_then_changes() {
        let bridge = Bridge::default();
        let code = bridge.info().code;
        assert_eq!(code.len(), 6);
        assert!(matches!(bridge.pair(&code), Pairing::Paired(_)));
        assert!(bridge.info().paired);
        assert!(
            matches!(bridge.pair(&code), Pairing::Wrong),
            "the shown code is spent"
        );
    }

    #[test]
    fn two_typing_slips_still_pair_without_a_wait() {
        let bridge = Bridge::default();
        let now = Instant::now();
        assert!(matches!(bridge.pair_at("xxxxxx", now), Pairing::Wrong));
        assert!(matches!(bridge.pair_at("xxxxxx", now), Pairing::Wrong));
        let code = bridge.info().code;
        assert!(matches!(bridge.pair_at(&code, now), Pairing::Paired(_)));
    }

    #[test]
    fn wrong_codes_rest_longer_and_change_the_code() {
        let bridge = Bridge::default();
        let mut now = Instant::now();
        let shown = bridge.info().code;
        for _ in 0..2 {
            assert!(matches!(bridge.pair_at("xxxxxx", now), Pairing::Wrong));
        }
        assert!(matches!(bridge.pair_at("xxxxxx", now), Pairing::Wrong));
        // The third wrong code rests five seconds, even for the right one,
        // and knocking during the rest does not stretch it.
        assert!(matches!(bridge.pair_at(&shown, now), Pairing::Cooling(5)));
        assert!(matches!(
            bridge.pair_at("xxxxxx", now + Duration::from_secs(4)),
            Pairing::Cooling(1)
        ));
        now += Duration::from_secs(5);
        assert!(matches!(bridge.pair_at("xxxxxx", now), Pairing::Wrong));
        now += Duration::from_secs(15);
        assert!(matches!(bridge.pair_at("xxxxxx", now), Pairing::Wrong));
        assert_ne!(bridge.info().code, shown, "five wrong codes change it");
    }

    #[test]
    fn twenty_wrong_codes_block_until_the_user_resets() {
        let bridge = Bridge::default();
        let mut now = Instant::now();
        for attempt in 1..MAX_TOTAL_FAILURES {
            assert!(
                matches!(bridge.pair_at("xxxxxx", now), Pairing::Wrong),
                "attempt {attempt}"
            );
            now += Duration::from_secs(301);
        }
        assert!(matches!(bridge.pair_at("xxxxxx", now), Pairing::Blocked));
        assert!(bridge.info().blocked);
        let code = bridge.info().code;
        assert!(
            matches!(bridge.pair_at(&code, now), Pairing::Blocked),
            "even the right code waits for the reset"
        );
        let info = bridge.reset();
        assert!(!info.blocked);
        assert!(matches!(
            bridge.pair_at(&info.code, now),
            Pairing::Paired(_)
        ));
    }

    #[test]
    fn resetting_revokes_the_token() {
        let bridge = Bridge::default();
        let code = bridge.info().code;
        let Pairing::Paired(token) = bridge.pair(&code) else {
            panic!("the shown code pairs");
        };
        assert!(bridge.accepts(&token));
        let info = bridge.reset();
        assert!(!bridge.accepts(&token), "the old token stops working");
        assert!(!info.paired);
        assert_ne!(info.code, code);
    }

    #[test]
    fn a_style_carries_what_photoshop_applies() {
        let mut text = Text::default();
        text.style.chars.family = Some("Anime Ace".to_owned());
        text.style.chars.size = Some(24.0);
        text.style.chars.fill = Some(koharu_scene::Rgba([1.0, 0.5, 0.0, 1.0]));
        text.style.align = Some(Align::Center);
        let style = style_json(&text);
        assert_eq!(style["family"], "Anime Ace");
        assert_eq!(style["size"], 24.0);
        assert_eq!(style["fill"], json!([255, 128, 0]));
        assert_eq!(style["align"], "center");
        assert_eq!(style["direction"], "horizontal");
        assert_eq!(frame_json(&text), Value::Null, "point text has no frame");
    }

    fn snapshot(text: &str) -> Snapshot {
        Snapshot {
            translation: Some(text.to_owned()),
            style: Some(StyleIn {
                family: Some("Anime Ace".to_owned()),
                weight: Some(400),
                italic: Some(false),
                size: Some(24.0),
                fill: Some([0, 0, 0]),
                tracking: Some(0.0),
                align: Some("center".to_owned()),
                line_height: Some(1.2),
                direction: Some("horizontal".to_owned()),
                ..StyleIn::default()
            }),
            frame: Some(FrameIn {
                x: 10.0,
                y: 20.0,
                width: 100.0,
                height: 50.0,
            }),
            ..Snapshot::default()
        }
    }

    fn sent(base: Snapshot, current: Current) -> SendBlock {
        SendBlock {
            id: Uuid::new_v4().to_string(),
            base,
            current,
            force: false,
        }
    }

    fn current_of(base: &Snapshot) -> Current {
        Current {
            translation: base.translation.clone(),
            approved: base.approved,
            locked: base.locked,
            style: base.style.clone(),
            move_by: None,
        }
    }

    #[test]
    fn a_send_applies_text_style_and_position() {
        let base = snapshot("Hola");
        let mut current = current_of(&base);
        current.translation = Some("¡Hola!".to_owned());
        current.style.as_mut().unwrap().size = Some(30.0);
        current.move_by = Some(MoveBy { dx: 5.0, dy: -3.0 });
        let planned = plan(
            LayerId(Uuid::new_v4()),
            &sent(base.clone(), current),
            &base,
            None,
            Categories::default(),
            true,
        );
        assert!(planned.conflict.is_empty());
        assert_eq!(planned.ops.len(), 3, "text, style, and transform");
    }

    #[test]
    fn a_block_both_sides_changed_conflicts_until_forced() {
        let base = snapshot("Hola");
        let mut current = current_of(&base);
        current.translation = Some("Desde Photoshop".to_owned());
        let held = snapshot("Desde ComicEditor");
        let mut block = sent(base, current);
        let planned = plan(
            LayerId(Uuid::new_v4()),
            &block,
            &held,
            None,
            Categories::default(),
            true,
        );
        assert_eq!(planned.conflict, ["texts"]);
        assert!(planned.ops.is_empty(), "a conflict touches nothing");

        block.force = true;
        let planned = plan(
            LayerId(Uuid::new_v4()),
            &block,
            &held,
            None,
            Categories::default(),
            true,
        );
        assert!(planned.conflict.is_empty());
        assert_eq!(planned.ops.len(), 1, "the chosen text lands");
    }

    #[test]
    fn a_locked_block_is_never_overwritten() {
        let mut base = snapshot("Hola");
        base.locked = true;
        let mut current = current_of(&base);
        current.translation = Some("Cambiado".to_owned());
        let mut block = sent(base.clone(), current);
        block.force = true;
        let id = LayerId(Uuid::new_v4());
        let planned = plan(id, &block, &base, Some(id), Categories::default(), true);
        assert!(planned.locked);
        assert!(planned.ops.is_empty());
    }

    #[test]
    fn photoshop_round_trips_are_not_style_changes() {
        let base = snapshot("Hola");
        let mut other = base.style.clone().unwrap();
        other.size = Some(24.4);
        other.align = Some("center".to_owned());
        assert!(style_changes(base.style.as_ref(), Some(&other)).is_empty());

        let mut unset = base.style.clone().unwrap();
        unset.align = None;
        other.align = Some("start".to_owned());
        assert!(style_changes(Some(&unset), Some(&other)).is_empty());
    }

    #[test]
    fn five_wrong_codes_change_the_code() {
        let bridge = Bridge::default();
        let code = bridge.info().code;
        let mut now = Instant::now();
        for _ in 0..MAX_FAILURES {
            assert!(matches!(bridge.pair_at("xxxxxx", now), Pairing::Wrong));
            // Past any rest the wrong code earned, so the next one counts.
            now += Duration::from_secs(301);
        }
        assert_ne!(bridge.info().code, code);
    }
}
