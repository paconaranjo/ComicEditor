//! A gesture in progress. Each kind is its own type, in its tool's module,
//! and this enum forwards every step to it, so the compiler checks every
//! step for every gesture. A gesture reads the canvas through a `Context`
//! and changes nothing: it answers effects, which the canvas applies.

use cursor_icon::CursorIcon;
use koharu_renderer::Frame;
use koharu_scene::{LayerId, Session};
use kurbo::{Point, Rect};
use parking_lot::Mutex;

use crate::{
    Brush, Colors, Effect, Grid, ManualKind, Stamp, Tool, Wand,
    draw::overlay::Overlay,
    selection::Selection,
    snapshot::Snapshot,
    tools::{
        block,
        brush::{Source, Stroke},
        direct::{Pick, Reshape},
        mark::Mark,
        pan::{Pan, Turn},
        select::Marquee,
        text::Draft,
        transform::Transform,
        zoom::Zoom,
    },
    view::{Sample, View},
};

/// What a tool reads while it handles a press or a gesture.
pub(crate) struct Context<'a> {
    pub view: &'a View,
    pub snapshot: &'a Snapshot,
    pub selection: &'a Selection,
    pub tool: Tool,
    pub brush: Brush,
    pub wand: Wand,
    pub stamp: Stamp,
    pub manual: ManualKind,
    /// Whether editing a balloon's outline moves the selected text's path
    /// frame with it, as the type bar's switch sets it.
    pub vector_link: bool,
    /// Where the clone stamp copies from, once an Alt-click set it.
    pub source: Option<Source>,
    pub grid: Grid,
    pub colors: Colors,
    /// Locked only to read pixels.
    pub session: &'a Mutex<Session>,
}

/// What a press starts, what it answers at once, and the anchors it picks
/// on the selected text's frame, which the canvas keeps.
#[derive(Default)]
pub(crate) struct Press {
    pub gesture: Option<Gesture>,
    pub effects: Vec<Effect>,
    pub anchors: Option<Vec<usize>>,
}

impl Press {
    pub fn starts(gesture: Gesture) -> Self {
        Self {
            gesture: Some(gesture),
            ..Self::default()
        }
    }

    pub fn answers(effects: Vec<Effect>) -> Self {
        Self {
            effects,
            ..Self::default()
        }
    }
}

/// What a gesture's preview depends on: it changes whenever the preview
/// would.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum GestureLook {
    /// Nothing the camera doesn't already show, as for a pan.
    None,
    Rect(Rect),
    Pointer(Point),
    Stroke {
        points: usize,
        last: Point,
    },
}

pub(crate) enum Gesture {
    Marquee(Marquee),
    Transform(Transform),
    Draft(Draft),
    /// A text block's box being drawn.
    Block(Draft),
    /// A manual panel, balloon, caption, sound effect, or text being drawn.
    Manual(Draft),
    Pan(Pan),
    /// The view turned by the rotate view tool.
    Turn(Turn),
    Stroke(Stroke),
    Reshape(Reshape),
    Pick(Pick),
    Mark(Mark),
    Zoom(Zoom),
}

impl Gesture {
    /// Follows the pointer through `samples`, oldest first.
    pub fn moved(&mut self, cx: &Context, samples: &[Sample]) -> Vec<Effect> {
        match self {
            Self::Marquee(marquee) => marquee.moved(samples),
            Self::Transform(transform) => transform.moved(cx, samples),
            Self::Draft(draft) | Self::Block(draft) | Self::Manual(draft) => {
                draft.moved(cx, samples)
            }
            Self::Pan(pan) => return pan.moved(cx.view, samples),
            Self::Turn(turn) => return turn.moved(samples),
            Self::Stroke(stroke) => return stroke.moved(cx, samples),
            Self::Reshape(reshape) => reshape.moved(samples),
            Self::Pick(pick) => pick.moved(samples),
            Self::Mark(mark) => mark.moved(samples),
            Self::Zoom(zoom) => zoom.moved(samples),
        }
        Vec::new()
    }

    /// Follows modifiers pressed or let go with the pointer still at
    /// `sample`, as Photoshop's snapping and Shift's steps do; whether the
    /// gesture reads them, which a transform and a box do.
    pub fn modified(&mut self, cx: &Context, sample: Sample) -> bool {
        match self {
            Self::Transform(transform) => transform.moved(cx, &[sample]),
            Self::Draft(draft) | Self::Block(draft) | Self::Manual(draft) => {
                draft.moved(cx, &[sample])
            }
            // Alt pressed while a handle drags breaks its anchor's
            // alignment with the pointer still.
            Self::Reshape(reshape) => reshape.moved(&[sample]),
            _ => return false,
        }
        true
    }

    /// What the gesture leaves when its pointer lifts.
    pub fn finish(self, cx: &Context) -> anyhow::Result<Vec<Effect>> {
        match self {
            Self::Marquee(marquee) => Ok(marquee.finish(cx)),
            Self::Transform(transform) => Ok(transform.finish(cx)),
            // The canvas types into a draft itself.
            Self::Draft(_) => Ok(Vec::new()),
            Self::Block(draft) => block::finish(&draft, cx),
            Self::Manual(draft) => block::manual(&draft, cx, cx.manual),
            Self::Pan(_) | Self::Turn(_) => Ok(Vec::new()),
            Self::Stroke(stroke) => stroke.finish(cx),
            Self::Reshape(reshape) => Ok(reshape.finish()),
            Self::Pick(pick) => Ok(pick.finish(cx.view)),
            // The canvas joins a mark to its area itself.
            Self::Mark(_) => Ok(Vec::new()),
            Self::Zoom(zoom) => Ok(zoom.finish(cx)),
        }
    }

    pub fn preview(&self, cx: &Context, overlay: &mut Overlay) -> anyhow::Result<()> {
        match self {
            Self::Marquee(marquee) => marquee.preview(overlay),
            Self::Transform(transform) => return transform.preview(overlay),
            Self::Draft(draft) | Self::Block(draft) | Self::Manual(draft) => draft.preview(overlay),
            Self::Pan(_) | Self::Turn(_) => {}
            Self::Stroke(stroke) => return stroke.preview(cx, overlay),
            Self::Reshape(reshape) => reshape.preview(overlay),
            Self::Pick(pick) => pick.preview(overlay),
            Self::Mark(mark) => mark.preview(overlay),
            Self::Zoom(zoom) => zoom.preview(cx, overlay),
        }
        Ok(())
    }

    /// The pointer's shape while it runs; `None` hides it.
    pub fn cursor(&self) -> Option<CursorIcon> {
        match self {
            Self::Marquee(_) => Some(CursorIcon::Default),
            Self::Transform(transform) => Some(transform.cursor()),
            Self::Draft(_) => Some(CursorIcon::Text),
            Self::Pan(_) | Self::Turn(_) => Some(CursorIcon::Grabbing),
            Self::Stroke(_) => None,
            Self::Reshape(reshape) => Some(reshape.cursor()),
            Self::Pick(_) => Some(CursorIcon::Default),
            Self::Block(_) | Self::Manual(_) | Self::Mark(_) => Some(CursorIcon::Crosshair),
            Self::Zoom(_) => Some(CursorIcon::ZoomIn),
        }
    }

    /// The anchors it picks on the selected text's frame, as its pointer
    /// lifts.
    pub fn picked(&self) -> Option<Vec<usize>> {
        match self {
            Self::Pick(pick) => Some(pick.picked()),
            _ => None,
        }
    }

    /// Whether it drags a frame's anchors, whose preview draws the frame.
    pub fn reshapes(&self) -> bool {
        matches!(self, Self::Reshape(_))
    }

    /// The layers its preview draws instead of the page.
    pub fn lifted(&self) -> &[LayerId] {
        match self {
            Self::Transform(transform) => transform.lifted(),
            _ => &[],
        }
    }

    pub fn look(&self) -> GestureLook {
        match self {
            Self::Marquee(marquee) => GestureLook::Rect(marquee.rect()),
            Self::Transform(transform) => GestureLook::Pointer(transform.current()),
            Self::Draft(draft) | Self::Block(draft) | Self::Manual(draft) => {
                GestureLook::Rect(draft.rect())
            }
            Self::Pan(_) | Self::Turn(_) => GestureLook::None,
            Self::Stroke(stroke) => stroke.look(),
            Self::Reshape(reshape) => GestureLook::Pointer(reshape.current()),
            Self::Pick(pick) => GestureLook::Rect(pick.rect()),
            Self::Mark(mark) => mark.look(),
            Self::Zoom(zoom) => zoom.look(),
        }
    }

    /// The frame the page draws while layers are lifted out of it.
    pub fn under(&self) -> Option<&Frame> {
        match self {
            Self::Transform(transform) => transform.under(),
            _ => None,
        }
    }

    /// The controls it drags, where the drag puts them.
    pub fn dragged(&self) -> Vec<crate::control::Control> {
        match self {
            Self::Transform(transform) => transform.dragged(),
            _ => Vec::new(),
        }
    }
}
