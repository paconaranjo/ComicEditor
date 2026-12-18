//! Page ops.

use std::collections::BTreeMap;

use kurbo::{Affine, BezPath};
use serde_json::json;

use super::Run;
use crate::{
    Background, Content, Created, Error, Hash, Image, Layer, LayerId, NewLayer, Offset, Page,
    PageId, Path, PixelFormat, Projection, Rect, Ref, Result, Size, Text, Transform, Uuid, tiles,
};

impl Run<'_, '_> {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn add_page(
        &mut self,
        op: usize,
        id: Option<&Ref>,
        index: usize,
        size: Option<Size>,
        background: Option<&Hash>,
        region: Option<Rect>,
        name: Option<&str>,
    ) -> Result<()> {
        // A page made from a file takes the size of what it shows of it.
        let (size, background) = match (size, background) {
            (Some(size), None) if region.is_none() => (size, None),
            (None, Some(file)) => {
                let background = Background {
                    file: *file,
                    visible: true,
                    region,
                };
                (self.shown(op, &background)?, Some(background))
            }
            _ => {
                return Err(Error::invalid(
                    op,
                    "a page takes a size or a background, and a region only with a background",
                ));
            }
        };
        if size.width == 0 || size.height == 0 {
            return Err(Error::invalid(op, "a page needs a nonzero size"));
        }
        if index > self.project.order.len() {
            return Err(Error::invalid(
                op,
                format!("index {index} is past the last page"),
            ));
        }
        let (uuid, label) = self.new_id(op, id)?;
        let id = PageId(uuid);
        self.project.order.insert(index, id);
        self.project.pages.insert(
            id,
            Page {
                id,
                size,
                background,
                name: name.map(str::to_owned),
                layers: Vec::new(),
            },
        );
        self.created.push(Created::Page { id, label });
        Ok(())
    }

    pub(super) fn move_page(&mut self, op: usize, page: &Ref, index: usize) -> Result<()> {
        let id = self.page(page)?;
        if index >= self.project.order.len() {
            return Err(Error::invalid(
                op,
                format!("index {index} is past the last page"),
            ));
        }
        let order = &mut self.project.order;
        let from = order.index_of(&id).expect("every page is in the order");
        order.remove(from);
        order.insert(index, id);
        Ok(())
    }

    /// A new background must show a part of the page's size.
    pub(super) fn set_background(
        &mut self,
        op: usize,
        page: &Ref,
        background: Option<&Background>,
    ) -> Result<()> {
        let id = self.page(page)?;
        if let Some(background) = background {
            let size = self.shown(op, background)?;
            let page = &self.project.pages[&id];
            if size != page.size {
                return Err(Error::invalid(
                    op,
                    format!(
                        "file {} shows {}×{}, but the page is {}×{}",
                        background.file, size.width, size.height, page.size.width, page.size.height
                    ),
                ));
            }
        }
        self.project
            .pages
            .get_mut(&id)
            .expect("the page was just found")
            .background = background.copied();
        Ok(())
    }

    /// The size of what `background` shows of its file: the whole file, or
    /// its region, which must lie inside the file and not be empty.
    fn shown(&self, op: usize, background: &Background) -> Result<Size> {
        let file = self.image_size(op, &background.file)?;
        let Some(region) = background.region else {
            return Ok(file);
        };
        let fits = |at: i32, length: u32, within: u32| {
            u32::try_from(at).is_ok_and(|at| {
                length > 0 && at.checked_add(length).is_some_and(|end| end <= within)
            })
        };
        if !(fits(region.x, region.width, file.width) && fits(region.y, region.height, file.height))
        {
            return Err(Error::invalid(
                op,
                format!(
                    "region {}×{} at {}, {} isn't inside file {}, which is {}×{}",
                    region.width,
                    region.height,
                    region.x,
                    region.y,
                    background.file,
                    file.width,
                    file.height
                ),
            ));
        }
        Ok(Size {
            width: region.width,
            height: region.height,
        })
    }

    /// Its layers and their pixels go with it.
    pub(super) fn remove_page(&mut self, page: &Ref) -> Result<()> {
        let id = self.page(page)?;
        while !self.project.pages[&id].layers.is_empty() {
            let layer = self.project.take(id, &[0]);
            self.forget(&layer);
        }
        self.project.pages.remove(&id);
        self.project.order.retain(|page| *page != id);
        Ok(())
    }

    /// Resizes a page to `size`, as Photoshop's Image Size does: every
    /// layer's geometry scales with it and raster pixels are resampled
    /// (Lanczos), so coordinates stay where they were on the picture. A
    /// background that no longer matches the page becomes the bottom
    /// layer, named Original and scaled to fit, its file untouched; the
    /// page then has no background. Locked layers scale too, as they do
    /// in Photoshop, or the page would tear.
    pub(super) fn resize_page(&mut self, op: usize, page: &Ref, size: Size) -> Result<()> {
        if size.width == 0 || size.height == 0 {
            return Err(Error::invalid(op, "a page needs a nonzero size"));
        }
        let id = self.page(page)?;
        let old = self.project.pages[&id].size;
        if old == size {
            return Ok(());
        }
        let sx = f64::from(size.width) / f64::from(old.width);
        let sy = f64::from(size.height) / f64::from(old.height);
        // Pictures first: their tiles resample against the old offsets.
        let pictures = pictures(&self.project.pages[&id].layers);
        for (layer, format, offset) in pictures {
            self.resample(layer, format, offset, sx, sy)?;
        }
        let page = self
            .project
            .pages
            .get_mut(&id)
            .expect("the page was just found");
        page.size = size;
        for layer in &mut page.layers {
            scale_layer(layer, sx, sy);
        }
        if let Some(background) = page.background.take() {
            let region = background.region.unwrap_or(Rect {
                x: 0,
                y: 0,
                width: old.width,
                height: old.height,
            });
            let transform = Transform([
                [sx, 0.0, -f64::from(region.x) * sx],
                [0.0, sy, -f64::from(region.y) * sy],
            ]);
            let mut attributes = BTreeMap::new();
            attributes.insert(
                "restore".to_owned(),
                BTreeMap::from([
                    ("original".to_owned(), json!(true)),
                    (
                        "region".to_owned(),
                        json!({
                            "x": region.x, "y": region.y,
                            "width": region.width, "height": region.height,
                        }),
                    ),
                ]),
            );
            let original = Layer::new(
                LayerId(Uuid::now_v7()),
                NewLayer {
                    name: "Original".to_owned(),
                    visible: background.visible,
                    locked: false,
                    opacity: Default::default(),
                    blend: None,
                    attributes,
                    content: Content::Image(Image {
                        file: background.file,
                        transform,
                    }),
                },
            );
            self.project.insert(id, &[], 0, original);
        }
        Ok(())
    }

    /// Resamples one picture's tiles by (`sx`, `sy`) with Lanczos, writing
    /// them back at the scaled place. The layer's own offset is reset by
    /// `scale_layer`; tiles are stored at absolute page coordinates.
    fn resample(
        &mut self,
        layer: LayerId,
        format: PixelFormat,
        offset: Offset,
        sx: f64,
        sy: f64,
    ) -> Result<()> {
        let Some(map) = self.project.tiles.get(&layer).cloned() else {
            return Ok(());
        };
        if map.is_empty() {
            return Ok(());
        }
        let stored: Vec<tiles::Stored> = map
            .iter()
            .map(|((x, y), hash)| Ok((*x, *y, self.tx.blob(hash)?)))
            .collect::<Result<_>>()?;
        let decoded = tiles::decode(&stored, format)?;
        let side = i64::from(tiles::Tile::SIZE);
        let left = decoded
            .iter()
            .map(|t| i64::from(t.x) * side)
            .min()
            .unwrap_or(0)
            + i64::from(offset.x);
        let top = decoded
            .iter()
            .map(|t| i64::from(t.y) * side)
            .min()
            .unwrap_or(0)
            + i64::from(offset.y);
        let right = decoded
            .iter()
            .map(|t| (i64::from(t.x) + 1) * side)
            .max()
            .unwrap_or(0)
            + i64::from(offset.x);
        let bottom = decoded
            .iter()
            .map(|t| (i64::from(t.y) + 1) * side)
            .max()
            .unwrap_or(0)
            + i64::from(offset.y);
        let (width, height) = ((right - left) as u32, (bottom - top) as u32);
        let bpp = tiles::bytes_per_pixel(format);
        let mut pixels = vec![0u8; width as usize * height as usize * bpp];
        for tile in &decoded {
            let tx = (i64::from(tile.x) * side + i64::from(offset.x) - left) as usize;
            let ty = (i64::from(tile.y) * side + i64::from(offset.y) - top) as usize;
            let row = tiles::Tile::SIZE as usize * bpp;
            for y in 0..tiles::Tile::SIZE as usize {
                let source = y * row;
                let target = ((ty + y) * width as usize + tx) * bpp;
                pixels[target..target + row].copy_from_slice(&tile.pixels[source..source + row]);
            }
        }
        let new_width = ((f64::from(width) * sx).round() as u32).max(1);
        let new_height = ((f64::from(height) * sy).round() as u32).max(1);
        let resized: Vec<u8> = match format {
            PixelFormat::Rgba8 => {
                let image = image::RgbaImage::from_raw(width, height, pixels)
                    .expect("the tiles filled the picture");
                image::imageops::resize(
                    &image,
                    new_width,
                    new_height,
                    image::imageops::FilterType::Lanczos3,
                )
                .into_raw()
            }
            PixelFormat::Gray8 => {
                let image = image::GrayImage::from_raw(width, height, pixels)
                    .expect("the tiles filled the picture");
                image::imageops::resize(
                    &image,
                    new_width,
                    new_height,
                    image::imageops::FilterType::Lanczos3,
                )
                .into_raw()
            }
        };
        let rect = Rect {
            x: (left as f64 * sx).round() as i32,
            y: (top as f64 * sy).round() as i32,
            width: new_width,
            height: new_height,
        };
        let mut map = crate::project::TileMap::new();
        for (x, y, bytes) in tiles::write(&[], format, rect, &resized)? {
            if let Some(bytes) = bytes {
                map.insert((x, y), self.tx.put_blob(&bytes)?);
            }
        }
        match map.is_empty() {
            true => self.project.tiles.remove(&layer),
            false => self.project.tiles.insert(layer, map),
        };
        Ok(())
    }
}

/// Every picture in `layers`: its layer, format, and grid offset.
fn pictures(layers: &[Layer]) -> Vec<(LayerId, PixelFormat, Offset)> {
    let mut out = Vec::new();
    for layer in layers {
        match &layer.content {
            Content::Raster(raster) => {
                out.push((layer.id, PixelFormat::Rgba8, raster.offset));
            }
            Content::Mask(mask) => out.push((layer.id, PixelFormat::Gray8, mask.offset)),
            Content::Block(block) => {
                out.push((block.mask.id, PixelFormat::Gray8, block.mask.content.offset));
                out.push((
                    block.cleanup.id,
                    PixelFormat::Rgba8,
                    block.cleanup.content.offset,
                ));
            }
            _ => {}
        }
        out.extend(pictures(&layer.children));
    }
    out
}

/// `layer` and everything inside it, scaled by (`sx`, `sy`): transforms
/// compose, paths move, raster offsets land on the scaled grid (their
/// pixels were resampled to absolute coordinates, so the offset clears).
fn scale_layer(layer: &mut Layer, sx: f64, sy: f64) {
    let scale = Affine::scale_non_uniform(sx, sy);
    match &mut layer.content {
        Content::Image(image) => {
            image.transform = Transform::from(scale * Affine::from(image.transform));
        }
        Content::Raster(raster) => raster.offset = Offset::default(),
        Content::Mask(mask) => mask.offset = Offset::default(),
        Content::Shape(shape) => {
            shape.path = scaled_path(&shape.path, scale);
            if let Some(stroke) = &mut shape.stroke {
                stroke.width *= (sx + sy) / 2.0;
            }
        }
        Content::Text(text) => scale_text(text, scale),
        Content::Panel(panel) => panel.outline = scaled_path(&panel.outline, scale),
        Content::Balloon(balloon) => balloon.outline = scaled_path(&balloon.outline, scale),
        Content::Block(block) => {
            scale_text(&mut block.source, scale);
            if let Some(translation) = &mut block.translation {
                scale_text(translation, scale);
            }
            block.mask.content.offset = Offset::default();
            block.cleanup.content.offset = Offset::default();
        }
        Content::Group(_) => {}
    }
    for child in &mut layer.children {
        scale_layer(child, sx, sy);
    }
}

fn scale_text(text: &mut Text, scale: Affine) {
    text.transform = Projection::from(scale) * text.transform;
}

fn scaled_path(path: &Path, scale: Affine) -> Path {
    let scaled: BezPath = scale * BezPath::from(path);
    Path::try_from(scaled.to_svg()).expect("a scaled path still parses")
}
