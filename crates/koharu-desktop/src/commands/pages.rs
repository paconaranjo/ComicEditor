//! The pages: the one the canvas shows, and the pages rail's thumbnails.

use std::sync::Arc;

use anyhow::{Context as _, anyhow, ensure};
use koharu_scene::{LayerId, PageId, Rect};
use tauri::State;

use super::{Bytes, Result, reference::color_for};
use crate::{
    app::{App, FacingPage},
    events,
};

/// How tall a thumbnail is, in pixels.
const HEIGHT: u32 = 256;

/// How wide a thumbnail can be, in pixels: libwebp's `WEBP_MAX_DIMENSION`,
/// which the webp crate doesn't export.
const WEBP_WIDEST: u32 = 16_383;

/// The page as it renders, `HEIGHT` pixels tall, or `WEBP_WIDEST` wide for a
/// page too wide for that, as WebP: drawn twice as large and shrunk, as masks'
/// edges are jagged drawn at that size.
#[tauri::command]
#[specta::specta]
pub async fn get_page_thumbnail(app: State<'_, Arc<App>>, page: PageId) -> Result<Bytes> {
    let app = Arc::clone(&app);
    Ok(tokio::task::spawn_blocking(move || thumbnail(&app, page).map(Bytes)).await??)
}

/// The page's thumbnail as WebP, for the pages rail and the Photoshop
/// panel alike. Drawn on the caller's blocking thread.
pub(crate) fn thumbnail(app: &App, page: PageId) -> anyhow::Result<Vec<u8>> {
    let session = app.session()?;
    let frame = {
        let session = session.lock();
        let color = color_for(&session.project(), page).unwrap_or_default();
        app.renderer
            .passing()
            .render_with_color(&session, page, color)?
    };
    let area = frame.area();
    ensure!(!area.is_zero_area(), "the page is empty");
    // A page wider than `WEBP_WIDEST` at `HEIGHT` shrinks to fit it, as
    // libwebp can't encode past it. Any other page keeps `HEIGHT` exactly,
    // which scaling its height by `HEIGHT / height` can round down from.
    let width = area.width() * f64::from(HEIGHT) / area.height();
    let shrink = (f64::from(WEBP_WIDEST) / width).min(1.0);
    let (width, height) = (
        (width * shrink).max(1.0) as u32,
        (f64::from(HEIGHT) * shrink).max(1.0) as u32,
    );
    let drawn = frame.rasterize_scaled(width * 2, height * 2)?;
    let image = image::imageops::thumbnail(&drawn, width, height);
    let encoder = webp::Encoder::from_rgba(image.as_raw(), image.width(), image.height());
    let encoded = encoder
        .encode_simple(false, 80.0)
        .map_err(|error| anyhow!("libwebp failed with {error:?}"))?;
    Ok(encoded.to_vec())
}

/// How tall the restoration preview is at most, in pixels: near the page's
/// own height, so before and after differ visibly on screen. The 256-pixel
/// thumbnail stretched over the canvas made both sides equally blurry.
const PREVIEW_HEIGHT: u32 = 2048;

/// The page as it renders, up to `PREVIEW_HEIGHT` pixels tall (never above
/// its own height), as WebP: the restoration preview's before and after.
#[tauri::command]
#[specta::specta]
pub async fn get_page_preview(app: State<'_, Arc<App>>, page: PageId) -> Result<Bytes> {
    let app = Arc::clone(&app);
    Ok(tokio::task::spawn_blocking(move || {
        let session = app.session()?;
        let frame = {
            let session = session.lock();
            let color = color_for(&session.project(), page).unwrap_or_default();
            app.renderer
                .passing()
                .render_with_color(&session, page, color)?
        };
        let area = frame.area();
        ensure!(!area.is_zero_area(), "the page is empty");
        let height = area.height().min(f64::from(PREVIEW_HEIGHT));
        let width = area.width() * height / area.height();
        let shrink = (f64::from(WEBP_WIDEST) / width).min(1.0);
        let (width, height) = (
            (width * shrink).max(1.0) as u32,
            (height * shrink).max(1.0) as u32,
        );
        let image = frame.rasterize_scaled(width, height)?;
        let encoder = webp::Encoder::from_rgba(image.as_raw(), image.width(), image.height());
        let encoded = encoder
            .encode_simple(false, 90.0)
            .map_err(|error| anyhow!("libwebp failed with {error:?}"))?;
        Ok(Bytes(encoded.to_vec()))
    })
    .await??)
}

/// The page the canvas shows.
#[tauri::command]
#[specta::specta]
pub fn get_shown_page(app: State<'_, Arc<App>>) -> Option<PageId> {
    app.project.lock().as_ref().and_then(|project| project.page)
}

/// Shows `page` on the canvas, with `facing` beside it in a two-page spread.
#[tauri::command]
#[specta::specta]
pub async fn show(
    app: State<'_, Arc<App>>,
    page: PageId,
    facing: Option<FacingPage>,
) -> Result<()> {
    let app = Arc::clone(&app);
    // The interface's frame with a new layout waits for the page.
    let showing = app.screen.showing();
    // Typing on the page shown commits before the page changes.
    app.screen.finish_typing(Arc::clone(&app)).await;
    Ok(tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let _showing = showing;
        let alone = {
            let mut project = app.project.lock();
            let project = project.as_mut().context("no project is open")?;
            let pages = project.session.lock().project();
            pages.page(page)?;
            if let Some(facing) = facing {
                pages.page(facing.page)?;
            }
            // Only the facing page goes, as when the reader leaves: the
            // canvas has the page, and drops the other without a render.
            let alone = project.page == Some(page) && project.facing.is_some() && facing.is_none();
            project.page = Some(page);
            project.facing = facing;
            alone
        };
        app.emit(events::PAGE, Some(page));
        if alone {
            app.screen.show_alone();
            Ok(())
        } else {
            app.refresh()
        }
    })
    .await??)
}

/// A block's original lettering as WebP: the page background inside the
/// source frame, padded a little so glyphs at its edge stay readable, for
/// checking the OCR against what was actually printed. The rendered page
/// would show the clean-up and translation instead, so this reads the
/// background file directly.
#[tauri::command]
#[specta::specta]
pub async fn get_block_crop(
    app: State<'_, Arc<App>>,
    page: PageId,
    block: LayerId,
) -> Result<Bytes> {
    let app = Arc::clone(&app);
    Ok(tokio::task::spawn_blocking(move || block_crop(&app, page, block).map(Bytes)).await??)
}

fn block_crop(app: &App, page: PageId, block: LayerId) -> anyhow::Result<Vec<u8>> {
    let session = app.session()?;
    let (background, bounds, bytes) = {
        let session = session.lock();
        let project = session.project();
        let background = project
            .page(page)?
            .background
            .context("the page has no background")?;
        let bounds = project
            .blocks(page)?
            .into_iter()
            .find(|(id, _)| *id == block)
            .and_then(|(_, block)| block.source.bounds())
            .context("the block has no source frame")?;
        let bytes = session.file(&background.file)?;
        (background, bounds, bytes)
    };
    let scan = background.crop(&image::load_from_memory(&bytes)?);
    let rect = Rect::covering(bounds, scan.width(), scan.height())
        .context("the block is outside the page")?;
    let pad_x = (rect.width / 8).max(8);
    let pad_y = (rect.height / 8).max(8);
    let x = (rect.x as u32).saturating_sub(pad_x);
    let y = (rect.y as u32).saturating_sub(pad_y);
    let width = (rect.width + pad_x * 2).min(scan.width() - x);
    let height = (rect.height + pad_y * 2).min(scan.height() - y);
    let crop = scan.crop_imm(x, y, width, height).to_rgba8();
    let encoder = webp::Encoder::from_rgba(crop.as_raw(), crop.width(), crop.height());
    let encoded = encoder
        .encode_simple(false, 90.0)
        .map_err(|error| anyhow!("libwebp failed with {error:?}"))?;
    Ok(encoded.to_vec())
}
