//! The preferences: `config.toml`'s sections, each handed to its owner when
//! saved, and each vendor's API key or sign-in.

use std::sync::Arc;

use futures::future::{AbortHandle, Abortable};
use koharu_agent::AgentConfig;
use koharu_config::{ModelsConfig, PrivacyConfig, StorageConfig, secrets::SecretString};
use koharu_llm::{Model, Providers, SignInPrompt, VENDORS};
use koharu_pipeline::{CustomModel, PipelineConfig};
use koharu_renderer::RendererConfig;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{State, Window, ipc::Channel};
use tauri_runtime_cef::CefRuntime;

use super::Result;
use crate::app::App;

#[derive(Clone, Debug, Serialize, Deserialize, Type)]
pub struct Preferences {
    pub pipeline: PipelineConfig,
    pub renderer: RendererConfig,
    pub agent: AgentConfig,
    pub providers: Providers,
    pub storage: StorageConfig,
    pub privacy: PrivacyConfig,
    pub models: ModelsConfig,
}

fn preferences() -> anyhow::Result<Preferences> {
    Ok(Preferences {
        pipeline: koharu_config::get()?,
        renderer: koharu_config::get()?,
        agent: koharu_config::get()?,
        providers: koharu_config::get()?,
        storage: koharu_config::get()?,
        privacy: koharu_config::get()?,
        models: koharu_config::get()?,
    })
}

#[tauri::command]
#[specta::specta]
pub fn get_preferences() -> Result<Preferences> {
    Ok(preferences()?)
}

/// Saves every section, hands each to its owner, and answers them as the
/// file holds them now.
#[tauri::command]
#[specta::specta]
pub async fn save_preferences(
    app: State<'_, Arc<App>>,
    preferences: Preferences,
) -> Result<Preferences> {
    let app = Arc::clone(&app);
    Ok(tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let Preferences {
            pipeline,
            renderer,
            agent,
            providers,
            storage,
            privacy,
            models,
        } = preferences;
        koharu_config::update(|section: &mut PipelineConfig| *section = pipeline)?;
        koharu_config::update(|section: &mut RendererConfig| *section = renderer)?;
        koharu_config::update(|section: &mut AgentConfig| *section = agent)?;
        koharu_config::update(|section: &mut Providers| *section = providers)?;
        koharu_config::update(|section: &mut StorageConfig| *section = storage)?;
        koharu_config::update(|section: &mut PrivacyConfig| *section = privacy)?;
        koharu_config::update(|section: &mut ModelsConfig| *section = models)?;
        let saved = self::preferences()?;
        app.pipeline.set_config(saved.pipeline.clone());
        // The preferences are saved by now, so a page that fails to redraw
        // with them doesn't fail the save.
        if let Err(error) = app.refresh() {
            tracing::error!("failed to show the project: {error:#}");
        }
        Ok(saved)
    })
    .await??)
}

/// Koharu's own models, and each vendor's that has a key or a sign-in.
#[tauri::command]
#[specta::specta]
pub async fn list_models() -> Vec<Model> {
    koharu_llm::models().await
}

/// A vendor, by rig's name, and whether its sign-in or key is stored. What
/// the user gives it, a key, a sign-in, a server, is the interface's to say.
#[derive(Clone, Debug, Serialize, Type)]
pub struct Vendor {
    pub name: String,
    pub connected: bool,
}

/// Every vendor Koharu lists models from, in its order.
#[tauri::command]
#[specta::specta]
pub async fn list_vendors() -> Result<Vec<Vendor>> {
    let mut vendors = Vec::with_capacity(VENDORS.len());
    for &name in VENDORS {
        vendors.push(Vendor {
            name: name.to_owned(),
            connected: koharu_config::secrets::get(name).await?.is_some(),
        });
    }
    Ok(vendors)
}

/// Stores `vendor`'s API key, encrypted with the key the OS credential
/// store keeps, or forgets it for `None`.
#[tauri::command]
#[specta::specta]
pub async fn set_api_key(vendor: String, key: Option<String>) -> Result<()> {
    match key {
        Some(key) => koharu_config::secrets::set(&vendor, SecretString::from(key)).await?,
        None => koharu_config::secrets::delete(&vendor).await?,
    }
    Ok(())
}

/// The sign-in waiting for the user, which the next one or `stop_sign_in`
/// ends.
static SIGNING_IN: Mutex<Option<AbortHandle>> = Mutex::new(None);

/// Signs in to `vendor`, one that signs in, in place of the sign-in
/// waiting; `on_prompt` hears what the user must do. A stopped sign-in ends
/// without one.
#[tauri::command]
#[specta::specta]
pub async fn sign_in(vendor: String, on_prompt: Channel<SignInPrompt>) -> Result<()> {
    let (stop, stopped) = AbortHandle::new_pair();
    if let Some(waiting) = SIGNING_IN.lock().replace(stop) {
        waiting.abort();
    }
    let signed_in = koharu_llm::sign_in(&vendor, move |prompt| {
        let _ = on_prompt.send(prompt);
    });
    Ok(Abortable::new(signed_in, stopped).await.unwrap_or(Ok(()))?)
}

/// Stops the sign-in waiting for the user.
#[tauri::command]
#[specta::specta]
pub fn stop_sign_in() {
    if let Some(waiting) = SIGNING_IN.lock().take() {
        waiting.abort();
    }
}

/// Signs out of `vendor`: the vendor revokes the sign-in, and Koharu
/// deletes it.
#[tauri::command]
#[specta::specta]
pub async fn sign_out(vendor: String) -> Result<()> {
    Ok(koharu_llm::sign_out(&vendor).await?)
}

/// Downloaded model packages and their sizes, for Options → Models.
/// The spelling dictionaries are downloaded packages too, kept in their
/// own folder outside the model store, so they are listed alongside the
/// models from there.
#[tauri::command]
#[specta::specta]
pub async fn list_installed_models() -> Vec<koharu_runtime::InstalledModel> {
    tokio::task::spawn_blocking(|| {
        let mut installed = koharu_runtime::list_installed();
        installed.extend(super::dictionaries::installed());
        installed.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes).then(a.name.cmp(&b.name)));
        installed
    })
    .await
    .unwrap_or_default()
}

/// Uninstalls one downloaded model package; it downloads again on use.
/// A `dictionary/<language>` id removes that spelling dictionary
/// instead of a model package.
#[tauri::command]
#[specta::specta]
pub async fn uninstall_model(id: String) -> Result<()> {
    if let Some(language) = id.strip_prefix("dictionary/") {
        return Ok(super::dictionaries::uninstall(language)?);
    }
    Ok(koharu_runtime::uninstall_model(&id).await?)
}

/// Picks the user's own ONNX restoration models: `.onnx` files, or a
/// whole folder scanned recursively. Each is copied into ComicEditor's
/// `restore-models` folder; the scale comes from the file name when it
/// declares one (`2x_...`), else 0 for the interface to ask.
#[tauri::command]
#[specta::specta]
pub async fn pick_custom_restore_models(
    window: Window<CefRuntime>,
    folder: bool,
) -> Result<Vec<CustomModel>> {
    let dialog = rfd::AsyncFileDialog::new().set_parent(&window);
    let picked: Vec<std::path::PathBuf> = if folder {
        match dialog.pick_folder().await {
            Some(dir) => scan_onnx_folder(dir.path()),
            None => Vec::new(),
        }
    } else {
        dialog
            .add_filter("ONNX", &["onnx"])
            .pick_files()
            .await
            .map(|files| files.iter().map(|file| file.path().to_owned()).collect())
            .unwrap_or_default()
    };
    if picked.is_empty() {
        return Ok(Vec::new());
    }
    Ok(tokio::task::spawn_blocking(move || import_custom_models(&picked)).await??)
}

/// Every `.onnx` under `root`, recursively, in path order.
fn scan_onnx_folder(root: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut found = Vec::new();
    let mut stack = vec![root.to_owned()];
    while let Some(at) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(at) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("onnx"))
            {
                found.push(path);
            }
        }
    }
    found.sort();
    found
}

fn import_custom_models(picked: &[std::path::PathBuf]) -> anyhow::Result<Vec<CustomModel>> {
    let folder = custom_models_folder();
    std::fs::create_dir_all(&folder)?;
    let mut models = Vec::new();
    for source in picked {
        let file_name = source
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "modelo.onnx".to_owned());
        let stem = file_name
            .strip_suffix(".onnx")
            .or_else(|| file_name.strip_suffix(".ONNX"))
            .unwrap_or(&file_name)
            .to_owned();
        let size = std::fs::metadata(source)
            .map(|meta| meta.len())
            .unwrap_or(0);
        // Same name and size is the same model: importing again reuses it.
        let target_name = format!("{stem}-{size}.onnx");
        let target = folder.join(target_name);
        if !target.exists() {
            std::fs::copy(source, &target)?;
        }
        models.push(CustomModel {
            id: format!("custom:{stem}-{size}"),
            name: stem.clone(),
            path: target.to_string_lossy().into_owned(),
            scale: koharu_pipeline::scale_from_name(&file_name),
        });
    }
    Ok(models)
}

fn custom_models_folder() -> std::path::PathBuf {
    if let Some(chosen) = koharu_config::get::<koharu_config::StorageConfig>()
        .ok()
        .and_then(|storage| storage.folder())
    {
        return chosen.join("restore-models");
    }
    if let Some(root) = koharu_runtime::root() {
        return root.join("restore-models");
    }
    dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("ComicEditor")
        .join("restore-models")
}
