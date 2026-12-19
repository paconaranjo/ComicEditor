//! The fonts the Inspector offers and Options manages. The bundled ones'
//! catalog and faces are downloaded on first use; imported ones live in
//! ComicEditor's own fonts folder, never installed in the system.

use std::path::PathBuf;

use koharu_renderer::fonts::{self, FontFamily, imported};
use tauri::Window;
use tauri_runtime_cef::CefRuntime;
use koharu_renderer::fonts::{self, FontFamily};
use koharu_scene::CharStyle;

use super::{Bytes, Result};

#[tauri::command]
#[specta::specta]
pub async fn list_fonts() -> Result<Vec<FontFamily>> {
    Ok(fonts::list().await?)
}

/// `family`'s name set in it, as WebP.
#[tauri::command]
#[specta::specta]
pub async fn get_font_preview(family: String) -> Result<Bytes> {
    Ok(Bytes(fonts::preview(&family).await?))
}

/// Picks .ttf/.otf/.ttc files and copies them into the fonts folder,
/// registering them at once. Gives back how many were imported.
#[tauri::command]
#[specta::specta]
pub async fn import_fonts(window: Window<CefRuntime>) -> Result<u32> {
    let picked = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .add_filter("Fonts", &imported::EXTENSIONS)
        .pick_files()
        .await;
    let paths: Vec<PathBuf> = picked
        .map(|files| files.iter().map(|file| file.path().to_owned()).collect())
        .unwrap_or_default();
    if paths.is_empty() {
        return Ok(0);
    }
    Ok(tokio::task::spawn_blocking(move || imported::import(&paths)).await??)
}

/// Deletes an imported font file by name; system and catalog fonts are
/// never deleted from here.
#[tauri::command]
#[specta::specta]
pub async fn delete_font(file: String) -> Result<()> {
    Ok(tokio::task::spawn_blocking(move || imported::delete(&file)).await??)
}

/// Opens the fonts folder in the file manager, creating it first, so fonts
/// can also be copied in by hand and picked up on refresh.
#[tauri::command]
#[specta::specta]
pub async fn open_fonts_folder() -> Result<()> {
    let folder = imported::folder();
    std::fs::create_dir_all(&folder)?;
    tauri_plugin_opener::reveal_item_in_dir(&folder)?;
    Ok(())
/// `letters` as `style` draws them, as WebP, which shows a saved style.
#[tauri::command]
#[specta::specta]
pub async fn get_style_sample(style: CharStyle, letters: String) -> Result<Bytes> {
    Ok(Bytes(fonts::sample(style, letters).await?))
}
