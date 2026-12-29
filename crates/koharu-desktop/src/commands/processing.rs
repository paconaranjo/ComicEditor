//! The pipeline's runs on the open project.

use std::{collections::BTreeSet, sync::Arc};

use koharu_pipeline::{
    Area, ContrastField, Event, Inpainter, Onto, PipelineConfig, RunId, Stage, Target,
};
use koharu_scene::{LayerId, PageId};
use tauri::State;

use super::Result;
use crate::app::App;

/// Runs `stages` on `target`; each run's events go out as `pipeline`.
#[tauri::command]
#[specta::specta]
pub fn run_pipeline(app: State<'_, Arc<App>>, target: Target, stages: Vec<Stage>) -> Result<RunId> {
    let sanitized: BTreeSet<Stage> = stages.iter().copied().collect();
    let (target_kind, target_count) = match &target {
        Target::Project => ("project", 0),
        Target::Pages(pages) => ("pages", pages.len()),
        Target::Blocks(blocks) => ("blocks", blocks.len()),
        Target::Area { .. } => ("area", 1),
    };
    tracing::info!(
        received = ?stages,
        sanitized = ?sanitized,
        target = target_kind,
        target_count,
        "etapas: selección recibida para ejecutar"
    );
    Ok(app.process(target, sanitized, None)?)
}

/// Writes a stage selection to the session log: the saved or chosen
/// names as they arrived and the sanitized selection actually kept.
/// Unknown saved values are counted, never copied into the log.
#[tauri::command]
#[specta::specta]
pub fn log_stage_selection(source: String, saved: Vec<String>, sanitized: Vec<Stage>) {
    let source = match source.as_str() {
        "saved" | "changed" => source.as_str(),
        _ => "unknown",
    };
    let (saved, unknown) = known_stage_names(&saved);
    let sanitized: BTreeSet<Stage> = sanitized.into_iter().collect();
    tracing::info!(
        source,
        saved = ?saved,
        unknown,
        sanitized = ?sanitized,
        "etapas: selección guardada/elegida y saneada"
    );
}

/// The known stage names in `saved`, in the order they arrived, and how
/// many values were not stage names at all.
fn known_stage_names(saved: &[String]) -> (Vec<&'static str>, usize) {
    let mut known = Vec::new();
    let mut unknown = 0;
    for value in saved {
        match value.as_str() {
            "restore" => known.push("restore"),
            "detect" => known.push("detect"),
            "recognize" => known.push("recognize"),
            "inpaint" => known.push("inpaint"),
            "translate" => known.push("translate"),
            _ => unknown += 1,
        }
    }
    (known, unknown)
}

#[cfg(test)]
mod tests {
    use super::known_stage_names;

    #[test]
    fn unknown_saved_values_are_counted_not_logged() {
        let saved = vec![
            "recognize".to_owned(),
            "private-value".to_owned(),
            "detect".to_owned(),
        ];
        assert_eq!(known_stage_names(&saved), (vec!["recognize", "detect"], 1));
    }
}

/// Fills the area the marquee, the lasso, and the magic wand marked with
/// `model` after `prompt`, or the inpainter's own prompt when there's none, as
/// Photoshop's Generative Fill does with the model its bar shows; `None` while
/// no area is marked. The model is this run's only, in the settings' place.
#[tauri::command]
#[specta::specta]
pub async fn fill(
    app: State<'_, Arc<App>>,
    prompt: Option<String>,
    model: Inpainter,
) -> Result<Option<RunId>> {
    tracing::info!(prompted = prompt.is_some(), %model, "fill");
    let Some((page, rect, pixels)) = app.screen.area().await.ok().flatten() else {
        return Ok(None);
    };
    let mut config = koharu_config::get::<PipelineConfig>()?;
    config.inpainter.model = model;
    let target = Target::Area {
        page,
        area: Area { rect, pixels },
        prompt,
        onto: Onto::New,
    };
    Ok(Some(app.process(
        target,
        BTreeSet::from([Stage::Inpaint]),
        Some(config),
    )?))
}

/// Stops every run, running and queued; what they finished stays.
#[tauri::command]
#[specta::specta]
pub fn stop_pipeline(app: State<'_, Arc<App>>) {
    app.pipeline.stop();
}

/// Unloads every model the pipeline loaded once the GPU's current call ends,
/// freeing its memory as Photoshop's Edit → Purge frees memory; each loads
/// again when a stage next needs it.
#[tauri::command]
#[specta::specta]
pub fn unload(app: State<'_, Arc<App>>) {
    tracing::info!("unload");
    app.pipeline.unload();
}

/// What every run told so far, for an interface that loaded late.
#[tauri::command]
#[specta::specta]
pub fn get_pipeline_events(app: State<'_, Arc<App>>) -> Vec<Event> {
    app.pipeline.told()
}

/// One block read again with the contrast model settings name for
/// `field`, returned and never written: the interface shows it beside
/// the field as it stands, and only the reviewer's click uses it.
#[tauri::command]
#[specta::specta]
pub async fn contrast_block(
    app: State<'_, Arc<App>>,
    page: PageId,
    block: LayerId,
    field: ContrastField,
) -> Result<String> {
    Ok(app
        .pipeline
        .contrast(app.session()?, page, block, field)
        .await?)
}
