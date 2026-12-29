//! The stages, each an async function over a task's pages that reads top to
//! bottom: CPU work on blocking threads, the model on the GPU thread through
//! `Task::inference`, and each page's result written as one undo step, so the
//! GPU goes on while a page is read or written. Only each stage knows its
//! models; the scheduler sees a stage through `key`.

pub(crate) mod detect;
pub(crate) mod inpaint;
pub(crate) mod recognize;
pub(crate) mod restore;
pub(crate) mod translate;

use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

use anyhow::anyhow;
use image::{DynamicImage, GrayImage, Luma};
use koharu_renderer::Renderer;
use koharu_scene::{Block, Content, Edit, Hash, LayerId, Op, PageId, Project, Rect, Session};
use kurbo::{BezPath, ParamCurve as _};
use parking_lot::Mutex;
use petgraph::stable_graph::NodeIndex;
use serde_json::{Value, json};
use strum::VariantArray;
use tokio::sync::{OwnedMutexGuard, oneshot};
use tokio_util::sync::CancellationToken;
use tracing::info_span;

use crate::{
    ContrastField, Event, PipelineConfig, RunId, Stage,
    event::Events,
    gpu::{Gpu, Key, Models, Turn},
    scheduler::Priority,
};

/// A page of a run that a task works on.
#[derive(Clone)]
pub(crate) struct Member {
    pub(crate) run: RunId,
    pub(crate) job: NodeIndex,
    pub(crate) page: PageId,
    /// The page's place in its run, from 0, which traces name it by.
    pub(crate) index: usize,
    /// The blocks a run on blocks works on; every block of the page when
    /// `None`.
    pub(crate) blocks: Option<Arc<[LayerId]>>,
    pub(crate) session: Arc<Mutex<Session>>,
    pub(crate) cancel: CancellationToken,
    /// Whether the app was told the stage started on the page, which it's
    /// told once, however many turns the stage takes.
    pub(crate) started: Arc<AtomicBool>,
}

impl Member {
    /// The page's number in the project, from 1, as the interface names
    /// it; its place in the run when the page is already gone.
    pub(crate) fn page_number(&self) -> usize {
        self.session
            .lock()
            .project()
            .pages()
            .position(|page| page.id == self.page)
            .map_or(self.index + 1, |at| at + 1)
    }

    /// How many text blocks the page holds now, locked or not: the
    /// count a stage's log compares before and after.
    pub(crate) fn block_count(&self) -> usize {
        self.session
            .lock()
            .project()
            .blocks(self.page)
            .map_or(0, |blocks| blocks.len())
    }

    /// The page's picture as stages read it: the restored base layer when
    /// one is showing, else the scan. Restoration reads `original` instead,
    /// so running it again starts from the untouched picture.
    pub(crate) fn scan(&self) -> anyhow::Result<Option<(Project, Arc<DynamicImage>)>> {
        if let Some(found) = self.restore_layer("base")? {
            return Ok(Some(found));
        }
        self.background_scan()
    }

    /// The untouched picture restoration starts from: the file the
    /// restored base records, else an Original layer an earlier version
    /// left, else the scan.
    pub(crate) fn original(&self) -> anyhow::Result<Option<(Project, Arc<DynamicImage>)>> {
        if let Some(found) = self.recorded_original()? {
            return Ok(Some(found));
        }
        if let Some(found) = self.restore_layer("original")? {
            return Ok(Some(found));
        }
        self.background_scan()
    }

    /// The untouched picture the restored base's `restore.original`
    /// record names, decoded (its recorded region cropped, for a page
    /// cut from a strip). No Original layer is kept for this any more.
    fn recorded_original(&self) -> anyhow::Result<Option<(Project, Arc<DynamicImage>)>> {
        let found = {
            let session = self.session.lock();
            let project = session.project();
            let Some(page) = project.page(self.page).ok() else {
                return Ok(None);
            };
            let record = page.layers.iter().find_map(|layer| {
                let restore = layer.attributes.get("restore")?;
                (restore.get("base").and_then(Value::as_bool) == Some(true))
                    .then(|| restore.get("original"))
                    .flatten()
            });
            let Some(record) = record else {
                return Ok(None);
            };
            let Some(file) = record
                .get("file")
                .and_then(Value::as_str)
                .and_then(|file| file.parse::<Hash>().ok())
            else {
                return Ok(None);
            };
            let region = record
                .get("region")
                .and_then(|region| serde_json::from_value::<Rect>(region.clone()).ok());
            (project, file, region)
        };
        let (project, file, region) = found;
        let read = || Ok(self.session.lock().file(&file)?);
        let decoded = Renderer::get().decoded(file, read)?;
        let image = match region {
            Some(region)
                if region.x > 0
                    || region.y > 0
                    || region.width != decoded.width()
                    || region.height != decoded.height() =>
            {
                Arc::new(decoded.crop_imm(
                    region.x.unsigned_abs(),
                    region.y.unsigned_abs(),
                    region.width,
                    region.height,
                ))
            }
            _ => decoded,
        };
        Ok(Some((project, image)))
    }

    /// The top-level image layer marked `restore.<mark>`, decoded (its
    /// recorded region cropped, for an Original cut from a strip).
    fn restore_layer(&self, mark: &str) -> anyhow::Result<Option<(Project, Arc<DynamicImage>)>> {
        let found = {
            let session = self.session.lock();
            let project = session.project();
            let Some(page) = project.page(self.page).ok() else {
                return Ok(None);
            };
            let layer = page.layers.iter().find(|layer| {
                (mark != "base" || layer.visible)
                    && layer
                        .attributes
                        .get("restore")
                        .and_then(|restore| restore.get(mark))
                        .and_then(Value::as_bool)
                        == Some(true)
            });
            let Some(layer) = layer else {
                return Ok(None);
            };
            let Content::Image(image) = &layer.content else {
                return Ok(None);
            };
            let region = layer
                .attributes
                .get("restore")
                .and_then(|restore| restore.get("region"))
                .and_then(|region| serde_json::from_value::<Rect>(region.clone()).ok());
            let file = image.file;
            (project, file, region)
        };
        let (project, file, region) = found;
        let read = || Ok(self.session.lock().file(&file)?);
        let decoded = Renderer::get().decoded(file, read)?;
        let image = match region {
            Some(region)
                if region.x > 0
                    || region.y > 0
                    || region.width != decoded.width()
                    || region.height != decoded.height() =>
            {
                Arc::new(decoded.crop_imm(
                    region.x.unsigned_abs(),
                    region.y.unsigned_abs(),
                    region.width,
                    region.height,
                ))
            }
            _ => decoded,
        };
        Ok(Some((project, image)))
    }

    fn background_scan(&self) -> anyhow::Result<Option<(Project, Arc<DynamicImage>)>> {
        let (project, background) = {
            let session = self.session.lock();
            let project = session.project();
            let Some(background) = project
                .page(self.page)
                .ok()
                .and_then(|page| page.background)
            else {
                return Ok(None);
            };
            (project, background)
        };
        let read = || Ok(self.session.lock().file(&background.file)?);
        let _span = info_span!("decode").entered();
        let decoded = Renderer::get().decoded(background.file, read)?;
        let scan = match background.region {
            // A long strip's pages share its decoding, as they're drawn.
            Some(_) => Arc::new(background.crop(&decoded)),
            None => decoded,
        };
        Ok(Some((project, scan)))
    }

    /// The blocks of `project`'s page the task works on, in reading order,
    /// but those locked or in a locked layer, which a run leaves as they are.
    pub(crate) fn blocks<'p>(&self, project: &'p Project) -> Vec<(LayerId, &'p Block)> {
        let mut blocks = project.blocks(self.page).unwrap_or_default();
        blocks.retain(|(id, _)| project.locked_at(*id).is_none());
        if let Some(only) = &self.blocks {
            blocks.retain(|(id, _)| only.contains(id));
        }
        blocks
    }

    /// Applies the ops `write` makes of the session as it is then, whose
    /// project a layer removed meanwhile isn't in, as one undo step named for
    /// `stage`; nothing once the run stopped.
    pub(crate) async fn apply(
        &self,
        stage: Stage,
        write: impl FnOnce(&Session) -> anyhow::Result<Vec<Op>> + Send + 'static,
    ) -> anyhow::Result<()> {
        let member = self.clone();
        tokio::task::spawn_blocking(move || {
            let _span = info_span!("write", %stage, page = member.index + 1).entered();
            let mut session = member.session.lock();
            if member.cancel.is_cancelled() {
                return Ok(());
            }
            let ops = write(&session)?;
            if !ops.is_empty() {
                // Name the page in the project, not the run, so History
                // tells one page's stage from another's and a failed
                // inpainting can be taken back on its own page without
                // losing that page's translation.
                let page = session
                    .project()
                    .pages()
                    .position(|page| page.id == member.page)
                    .map_or(member.index + 1, |at| at + 1);
                session.apply(Edit {
                    label: format!("{stage}@{page}"),
                    ops,
                })?;
            }
            Ok(())
        })
        .await?
    }
}

/// Block `id` as `project` holds it when a stage writes, if it's still there
/// and neither it nor a layer it's in is locked: a lock can come on while the
/// stage runs, and the scene refuses a page's whole edit for one locked write.
pub(crate) fn writable(project: &Project, id: LayerId) -> Option<&Block> {
    if project.locked_at(id).is_some() {
        return None;
    }
    match &project.layer(id).ok()?.content {
        Content::Block(block) => Some(block),
        _ => None,
    }
}

/// A stage on one or more pages at once, recognition's on several, and what
/// it reaches: the GPU at its place in line, and the events.
pub(crate) struct Task {
    pub(crate) stage: Stage,
    pub(crate) members: Vec<Member>,
    pub(crate) priority: Priority,
    pub(crate) gpu: Gpu,
    pub(crate) events: Events,
}

/// A stage's failure on one page alone, which its run goes past.
#[derive(Debug, thiserror::Error)]
#[error(transparent)]
pub(crate) struct Failed(pub(crate) anyhow::Error);

/// A stage's end once its run stopped, which isn't a failure.
#[derive(Debug, thiserror::Error)]
#[error("the run stopped")]
pub(crate) struct Stopped;

impl Task {
    /// `work` on the GPU thread at the task's place in line, with `members`
    /// started then, on their first turn. A stopped run's work is dropped
    /// unrun, and a panicking model fails its run rather than the thread every
    /// model is on.
    pub(crate) async fn inference<T: Send + 'static>(
        &self,
        members: &[&Member],
        work: impl FnOnce(&mut Models) -> anyhow::Result<T> + Send + 'static,
    ) -> anyhow::Result<T> {
        let stage = self.stage;
        let cancels: Vec<CancellationToken> = members.iter().map(|m| m.cancel.clone()).collect();
        let started = self.started_events(members);
        let pages: Vec<usize> = members.iter().map(|member| member.index + 1).collect();
        let events = self.events.clone();
        let queued = Instant::now();
        let (sender, receiver) = oneshot::channel();
        self.gpu.run(Turn::Stage(self.priority), move |models| {
            if cancels.iter().all(CancellationToken::is_cancelled) {
                return;
            }
            let _span =
                info_span!("inference", %stage, ?pages, waited = ?queued.elapsed()).entered();
            for event in started {
                events.send(event);
            }
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(models)))
                .unwrap_or_else(|panic| {
                    let message = panic
                        .downcast_ref::<&str>()
                        .map(|message| (*message).to_owned())
                        .or_else(|| panic.downcast_ref::<String>().cloned())
                        .unwrap_or_default();
                    Err(anyhow!("the model panicked: {message}"))
                });
            let _ = sender.send(result);
        });
        receiver.await.map_err(|_| Stopped)?
    }

    /// Tells the app `members` started, for a stage that doesn't wait for the
    /// GPU.
    pub(crate) fn started(&self, members: &[&Member]) {
        for event in self.started_events(members) {
            self.events.send(event);
        }
    }

    /// The Started events of `members` not yet started, which are then.
    fn started_events(&self, members: &[&Member]) -> Vec<Event> {
        members
            .iter()
            .filter(|member| !member.started.swap(true, Ordering::Relaxed))
            .map(|member| Event::Started {
                run: member.run,
                page: member.page,
                stage: self.stage,
            })
            .collect()
    }
}

/// What a stage needs besides its pages: the run's settings, its painted
/// area, and for a translation, its project's conversation.
pub(crate) struct Inputs {
    pub(crate) config: Arc<PipelineConfig>,
    pub(crate) area: Option<Arc<inpaint::AreaWork>>,
    pub(crate) conversation: Option<OwnedMutexGuard<translate::Conversation>>,
}

/// Runs `task`'s stage; a stopped run's end isn't a failure.
pub(crate) async fn run(task: Task, inputs: Inputs) -> anyhow::Result<()> {
    let config = &inputs.config;
    // Counts only: which stage ran on which page, and the blocks it
    // found and left. No wording, names, or identifiers reach the log.
    let before: Vec<(u64, usize, usize, usize)> = task
        .members
        .iter()
        .map(|member| {
            (
                member.run.0,
                member.page_number(),
                member.index + 1,
                member.block_count(),
            )
        })
        .collect();
    for &(run, page, run_page, blocks) in &before {
        tracing::info!(
            run,
            stage = %task.stage,
            page,
            run_page,
            blocks_before = blocks,
            "etapas: etapa ejecutada en página (inicio)"
        );
    }
    let started = Instant::now();
    let result = match task.stage {
        Stage::Restore => restore::restore(&task, config).await,
        Stage::Detect => detect::detect(&task, config).await,
        Stage::Recognize => recognize::recognize(&task, config).await,
        Stage::Inpaint => inpaint::inpaint(&task, config, inputs.area).await,
        Stage::Translate => {
            let conversation = inputs
                .conversation
                .expect("a translation holds its conversation");
            translate::translate(&task, config, conversation).await
        }
    };
    let stopped = matches!(&result, Err(error) if error.is::<Stopped>());
    for (member, &(run, page, run_page, blocks_before)) in task.members.iter().zip(&before) {
        tracing::info!(
            run,
            stage = %task.stage,
            page,
            run_page,
            blocks_before,
            blocks_after = member.block_count(),
            ok = result.is_ok() || stopped,
            stopped,
            elapsed_ms = started.elapsed().as_millis(),
            "etapas: etapa ejecutada en página (fin)"
        );
    }
    match result {
        Err(error) if error.is::<Stopped>() => Ok(()),
        result => result,
    }
}

/// One block read again with the contrast model for `field`, returned
/// and never written.
pub(crate) async fn contrast(
    task: Task,
    config: &PipelineConfig,
    field: ContrastField,
    conversation: Option<OwnedMutexGuard<translate::Conversation>>,
) -> anyhow::Result<String> {
    match field {
        ContrastField::Source => recognize::contrast(&task, config).await,
        ContrastField::Translation => {
            let mut conversation =
                conversation.expect("a contrast translation holds its conversation");
            translate::contrast(&task, config, &mut conversation).await
        }
    }
}

/// The model of Koharu's that `config` has `stage` load; `None` for a hosted
/// translation, which loads none and doesn't wait for the GPU.
pub(crate) fn key(stage: Stage, config: &PipelineConfig) -> Option<Key> {
    let name = match stage {
        Stage::Restore => config
            .restorer
            .chain()
            .iter()
            .map(|model| model.id())
            .collect::<Vec<_>>()
            .join("+"),
        Stage::Detect => {
            let detector = &config.detector;
            // With the font model, it's another load.
            match detector.style {
                true => format!("{} reading styles", detector.model),
                false => detector.model.to_string(),
            }
        }
        Stage::Recognize => config.recognizer.model.to_string(),
        Stage::Inpaint => config.inpainter.model.to_string(),
        Stage::Translate => {
            let translator = &config.translator;
            // A `vendor/model` reference: koharu-llm runs only its own
            // vendor's models in this process.
            let (vendor, _) = translator.model.split_once('/')?;
            if vendor != koharu_llm::KOHARU {
                return None;
            }
            // With its projector, it's another load.
            match translator.vision {
                true => format!("{} reading images", translator.model),
                false => translator.model.clone(),
            }
        }
    };
    Some(Key { stage, name })
}

/// Every model of Koharu's that `config` chooses, which a switch of settings
/// keeps.
pub(crate) fn chosen(config: &PipelineConfig) -> impl Iterator<Item = Key> + '_ {
    let mut contrast = config.clone();
    if let Some(model) = config.recognizer.contrast {
        contrast.recognizer.model = model;
    }
    if let Some(model) = &config.translator.contrast {
        contrast.translator.model = model.clone();
    }
    let mut keys: Vec<Key> = Stage::VARIANTS
        .iter()
        .filter_map(|&stage| key(stage, config))
        .chain(
            [Stage::Recognize, Stage::Translate]
                .iter()
                .filter_map(|&stage| key(stage, &contrast)),
        )
        .collect();
    // The automatic MangaJaNai entry loads one model per height class;
    // keep every class the chain could resolve to.
    let autos = config
        .restorer
        .chain()
        .iter()
        .filter(|model| model.manga_height(0).is_some())
        .count();
    if autos > 0
        && let Some(at) = keys.iter().position(|key| key.stage == Stage::Restore)
    {
        let base = keys.remove(at);
        let mut names = vec![base.name];
        for _ in 0..autos {
            names = names
                .iter()
                .flat_map(|name| {
                    [
                        "1200p", "1300p", "1400p", "1500p", "1600p", "1920p", "2048p",
                    ]
                    .map(|class| format!("{name}-{class}"))
                })
                .collect();
        }
        keys.extend(names.into_iter().map(|name| Key {
            stage: Stage::Restore,
            name,
        }));
    }
    keys.into_iter()
}

/// A model's record of what it did, in C2PA's vocabulary.
pub(crate) fn action(action: &str, model: &str, parameters: Option<Value>) -> Value {
    let mut value = json!({
        "action": action,
        "softwareAgent": {"name": model, "version": env!("CARGO_PKG_VERSION")},
        "digitalSourceType": "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
    });
    if let Some(parameters) = parameters {
        value["parameters"] = parameters;
    }
    value
}

/// The pixels of `rect` whose centres `outline` holds, as `Shape::contains`
/// tells them, a row at a time.
pub(crate) fn held(outline: &BezPath, rect: Rect) -> GrayImage {
    let mut lines = BezPath::new();
    kurbo::flatten(outline, 0.1, |element| lines.push(element));
    // Where the outline crosses each row's middle, and which way.
    let mut crossings = vec![Vec::new(); rect.height as usize];
    let row = |y: f64| (y - f64::from(rect.y) - 0.5).ceil().max(0.0) as usize;
    for line in lines.segments() {
        let (start, end) = (line.start(), line.end());
        let (top, bottom, way) = match start.y < end.y {
            true => (start, end, 1),
            false => (end, start, -1),
        };
        for at in row(top.y)..row(bottom.y).min(crossings.len()) {
            let y = f64::from(rect.y) + at as f64 + 0.5;
            let x = top.x + (bottom.x - top.x) * (y - top.y) / (bottom.y - top.y);
            crossings[at].push((x - f64::from(rect.x), way));
        }
    }
    let mut pixels = GrayImage::new(rect.width, rect.height);
    for (y, crossings) in crossings.iter_mut().enumerate() {
        crossings.sort_by(|(left, _), (right, _)| left.total_cmp(right));
        let mut winding = 0;
        for pair in crossings.windows(2) {
            winding += pair[0].1;
            if winding != 0 {
                let column = |x: f64| ((x - 0.5).ceil().max(0.0) as u32).min(rect.width);
                for x in column(pair[0].0)..column(pair[1].0) {
                    pixels.put_pixel(x, y as u32, Luma([255]));
                }
            }
        }
    }
    pixels
}
