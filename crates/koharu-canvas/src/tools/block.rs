//! The text block and manual tools: what a drag draws, for what detection
//! missed. A manual balloon holds a normal text block, a caption is a
//! narration block, and a sound effect an sfx block.

use koharu_scene::{Edit, Layer, LayerKind, Op, Rect, Ref};
use kurbo::{Point, Shape as _};
use serde_json::json;

use super::{added, text::Draft};
use crate::{Effect, ManualKind, gesture::Context};

/// The step adding a text block: its source's frame and its mask are the box,
/// and it goes in the balloon under the box's middle, else in the panel, else
/// on the page. A click adds none.
pub(crate) fn finish(draft: &Draft, cx: &Context) -> anyhow::Result<Vec<Effect>> {
    manual(draft, cx, ManualKind::Text)
}

/// The step adding what `kind` says over the box a drag draws, in one edit:
/// a panel on the page; a balloon, in the panel under it, holding a normal
/// text block inset from its outline; a caption, sound effect, or text as a
/// block of that role where it lies. A click adds none.
pub(crate) fn manual(draft: &Draft, cx: &Context, kind: ManualKind) -> anyhow::Result<Vec<Effect>> {
    let (page, size, drawn) = (cx.snapshot.page(), cx.snapshot.size(), draft.rect());
    if draft.clicked(cx) || Rect::covering(drawn, size.width as u32, size.height as u32).is_none() {
        return Ok(Vec::new());
    }
    let outline = format!(
        "M{} {} H{} V{} H{} Z",
        drawn.x0, drawn.y0, drawn.x1, drawn.y1, drawn.x0
    );
    let (ops, selected, label) = match kind {
        ManualKind::Panel => {
            let content = serde_json::from_value(json!({
                "kind": "panel",
                "outline": outline,
            }))?;
            let (id, add) = added(page, None, content);
            (vec![add], id, "add_panel")
        }
        ManualKind::Balloon => {
            // An ellipse inscribed in the drag, as a speech balloon is drawn;
            // its vectors stay editable like a detected balloon's.
            let (cx0, cy0) = (drawn.center().x, drawn.center().y);
            let (rx, ry) = (drawn.width() / 2.0, drawn.height() / 2.0);
            let k = 0.552_284_749_830_793_6;
            let ellipse = format!(
                "M{} {} C{} {} {} {} {} {} C{} {} {} {} {} {} C{} {} {} {} {} {} C{} {} {} {} {} {} Z",
                cx0 - rx,
                cy0,
                cx0 - rx,
                cy0 - k * ry,
                cx0 - k * rx,
                cy0 - ry,
                cx0,
                cy0 - ry,
                cx0 + k * rx,
                cy0 - ry,
                cx0 + rx,
                cy0 - k * ry,
                cx0 + rx,
                cy0,
                cx0 + rx,
                cy0 + k * ry,
                cx0 + k * rx,
                cy0 + ry,
                cx0,
                cy0 + ry,
                cx0 - k * rx,
                cy0 + ry,
                cx0 - rx,
                cy0 + k * ry,
                cx0 - rx,
                cy0,
            );
            let content = serde_json::from_value(json!({
                "kind": "balloon",
                "outline": ellipse,
            }))?;
            let holder = under(cx, &page.layers, LayerKind::Panel, drawn.center());
            let (balloon, add_balloon) = added(page, holder, content);
            // The text block inside, inset so it sits within the ellipse.
            let inset = drawn.inset((-drawn.width() * 0.16, -drawn.height() * 0.16));
            let (block, mut ops) = block_ops(cx, inset, Some(balloon), "text")?;
            ops.insert(0, add_balloon);
            (ops, block, "add_balloon")
        }
        ManualKind::Caption => {
            let holder = under(cx, &page.layers, LayerKind::Panel, drawn.center());
            let (id, ops) = block_ops(cx, drawn, holder.map(|layer| layer.id), "narration")?;
            (ops, id, "add_caption")
        }
        ManualKind::Sfx => {
            let holder = under(cx, &page.layers, LayerKind::Panel, drawn.center());
            let (id, ops) = block_ops(cx, drawn, holder.map(|layer| layer.id), "sfx")?;
            (ops, id, "add_sfx")
        }
        ManualKind::Text => {
            let holder = [LayerKind::Balloon, LayerKind::Panel]
                .into_iter()
                .find_map(|kind| under(cx, &page.layers, kind, drawn.center()));
            let (id, ops) = block_ops(cx, drawn, holder.map(|layer| layer.id), "text")?;
            (ops, id, "add_text")
        }
    };
    Ok(vec![
        Effect::Edit(Edit {
            label: label.to_owned(),
            ops,
        }),
        Effect::Selection(vec![selected]),
    ])
}

/// A normal text block of `role` over `drawn`, in `holder` or on the page:
/// its source's frame and its mask are the box.
fn block_ops(
    cx: &Context,
    drawn: kurbo::Rect,
    holder: Option<koharu_scene::LayerId>,
    role: &str,
) -> anyhow::Result<(koharu_scene::LayerId, Vec<Op>)> {
    let (page, size) = (cx.snapshot.page(), cx.snapshot.size());
    let rect = Rect::covering(drawn, size.width as u32, size.height as u32)
        .ok_or_else(|| anyhow::anyhow!("a block needs a box on the page"))?;
    let content = serde_json::from_value(json!({
        "kind": "block",
        "role": role,
        "source": {
            "frame": {"box": {"bounds": rect}},
            "direction": if rect.height > rect.width { "vertical" } else { "horizontal" },
        },
    }))?;
    // `added` takes the holder layer; a balloon just made in this same edit
    // is not in the page yet, so its block is added by id instead.
    let holder_layer = holder.and_then(|id| find(&page.layers, id));
    let (id, add) = match (holder, holder_layer) {
        (Some(holder_id), None) => {
            let id = koharu_scene::LayerId(koharu_scene::Uuid::now_v7());
            let op = Op::AddLayer {
                id: Some(Ref::from(id)),
                page: Ref::from(page.id),
                parent: Some(Ref::from(holder_id)),
                index: 0,
                layer: Box::new(koharu_scene::NewLayer {
                    name: String::new(),
                    visible: true,
                    locked: false,
                    opacity: koharu_scene::Opacity::OPAQUE,
                    blend: None,
                    attributes: koharu_scene::Attributes::new(),
                    content,
                }),
            };
            (id, op)
        }
        _ => added(page, holder_layer, content),
    };
    let mask = Op::WritePixels {
        layer: Ref::try_from(format!("${}.mask", id.0)).map_err(anyhow::Error::msg)?,
        rect,
        pixels: vec![255; rect.width as usize * rect.height as usize],
    };
    Ok((id, vec![add, mask]))
}

fn find(layers: &[Layer], id: koharu_scene::LayerId) -> Option<&Layer> {
    layers.iter().find_map(|layer| {
        (layer.id == id)
            .then_some(layer)
            .or_else(|| find(&layer.children, id))
    })
}

/// The topmost unlocked layer of `kind` whose outline holds `at`.
fn under<'l>(cx: &Context, layers: &'l [Layer], kind: LayerKind, at: Point) -> Option<&'l Layer> {
    layers
        .iter()
        .rev()
        .filter(|layer| !layer.locked)
        .find_map(|layer| {
            under(cx, &layer.children, kind, at).or_else(|| {
                let outline = cx.snapshot.outline(layer.id);
                (layer.kind() == kind && outline.is_some_and(|outline| outline.contains(at)))
                    .then_some(layer)
            })
        })
}
