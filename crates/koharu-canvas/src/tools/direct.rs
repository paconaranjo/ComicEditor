//! The direct selection and balloon vectors tools: a text's frame, or the
//! outline of the balloon holding it, reshaped by its anchors, as
//! Photoshop's Direct Selection tool reshapes a path, the text fitting the
//! new shape once the drag ends. A press on an anchor, a picked anchor's
//! handle, or a segment drags what it picks, Shift adding to the picked
//! anchors, and a marquee picks the anchors it encloses. A double click on
//! a segment adds an anchor there without changing the shape. A path stays
//! closed: removing anchors joins their neighbours, as Photoshop's Delete
//! Anchor Point tool does, where its Delete key would open the path.
//!
//! Editing a balloon's outline with the text linked to it moves the text's
//! path frame with the outline in the same edit: each frame anchor and
//! handle takes the outline anchors' and handles' moves weighted by how
//! near they lie, so a frame shaped by hand keeps its shape and follows.

use cursor_icon::CursorIcon;
use koharu_scene::{
    Content, Edit, Fit, Frame as TextFrame, Layer, LayerId, Op, Path, PathFit, Projection, Ref,
};
use kurbo::{
    BezPath, CubicBez, Line, ParamCurve as _, ParamCurveNearest as _, PathEl, PathSeg, Point, Rect,
    Shape as _, Vec2,
};
use serde_json::{Value, json};

use super::transform::Lettering;
use crate::{
    Effect, VectorAction,
    control::REACH,
    draw::overlay::Overlay,
    gesture::{Context, Gesture, Press},
    view::{Sample, View},
};

/// How finely a perspective flattens a frame's curves, in its own units.
const TOLERANCE: f64 = 0.1;

/// Which path the tool edits: the selected text's frame, or the outline of
/// the balloon holding it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Target {
    Frame,
    Balloon,
}

/// Which side of an anchor a handle lies on: the segment reaching it, or
/// the one leaving it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Side {
    In,
    Out,
}

/// The segment reaching an anchor from the one before it; a ring's first
/// anchor's is the one that closes the ring. A quadratic segment becomes
/// the cubic of the same shape when the path is read, so every curve's
/// handles are the two a cubic has.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Segment {
    Line,
    Cubic(Point, Point),
}

/// One closed subpath: its anchors, each with the segment reaching it.
type Ring = Vec<(Point, Segment)>;

/// A segment a press found: the anchors at both its ends, where it sits
/// ring by ring, and how far along it the press lies.
type SegmentHit = ([usize; 2], usize, usize, f64);

/// The balloon holding the selected text, as the tool edits it: its layer
/// and its outline's rings in page coordinates.
#[derive(Clone, Debug)]
struct Balloon {
    layer: LayerId,
    rings: Vec<Ring>,
}

/// A text's frame as the tool edits it: its rings in the text's own
/// coordinates, the map that puts them on the page, and the frame they came
/// from, whose fit and anchor an edit keeps. With the balloon target, the
/// balloon's outline is what the anchors edit, and the frame is only what
/// a linked edit moves with it.
#[derive(Clone, Debug)]
pub(crate) struct Shape {
    layer: LayerId,
    lettering: Lettering,
    frame: TextFrame,
    transform: Projection,
    rings: Vec<Ring>,
    balloon: Option<Balloon>,
    target: Target,
    /// Whether a balloon edit moves the text's path frame with the outline.
    link: bool,
}

impl Shape {
    /// `layer`'s frame, when the tool can edit it: a path, or a box that
    /// becomes one, but not a growing box, which has no path form, nor point
    /// text, nor a locked layer, nor a frame that reaches its horizon.
    pub fn of(cx: &Context, layer: LayerId) -> Option<Self> {
        if cx.snapshot.control(layer)?.locked {
            return None;
        }
        let (lettering, text) = Lettering::of(&cx.snapshot.layer(layer)?.content)?;
        let path = match &text.frame {
            TextFrame::Path { path, .. } => BezPath::from_svg(path.as_str()).ok()?,
            TextFrame::Box { bounds, fit, .. } if *fit != Fit::Grow => {
                Rect::from(*bounds).to_path(0.1)
            }
            _ => return None,
        };
        text.transform.map_path(&path, TOLERANCE)?;
        let rings = rings(&path);
        (!rings.is_empty()).then(|| Self {
            layer,
            lettering,
            frame: text.frame.clone(),
            transform: text.transform,
            rings,
            balloon: None,
            target: Target::Frame,
            link: false,
        })
    }

    /// The outline of the balloon holding `layer`'s text, when there is
    /// one the tool can edit: the text inside a balloon, and neither it,
    /// the balloon, nor a layer above them locked. A caption or a sound
    /// effect outside a balloon has no outline to edit, and none is
    /// invented for it. The text's own frame may be any shape; only a path
    /// frame follows a linked edit.
    pub fn balloon(cx: &Context, layer: LayerId, link: bool) -> Option<Self> {
        cx.snapshot.control(layer)?;
        let (lettering, text) = Lettering::of(&cx.snapshot.layer(layer)?.content)?;
        let path = ancestors(&cx.snapshot.page().layers, layer)?;
        if path.iter().any(|layer| layer.locked) {
            return None;
        }
        let balloon = path[..path.len() - 1]
            .iter()
            .rev()
            .find(|layer| matches!(layer.content, Content::Balloon(_)))?;
        let Content::Balloon(held) = &balloon.content else {
            return None;
        };
        let outline = BezPath::from_svg(held.outline.as_str()).ok()?;
        let outline_rings = rings(&outline);
        if outline_rings.is_empty() {
            return None;
        }
        let frame_rings = match &text.frame {
            TextFrame::Path { path, .. } => BezPath::from_svg(path.as_str())
                .map(|path| rings(&path))
                .unwrap_or_default(),
            TextFrame::Box { bounds, fit, .. } if *fit != Fit::Grow => {
                rings(&Rect::from(*bounds).to_path(0.1))
            }
            _ => Vec::new(),
        };
        Some(Self {
            layer,
            lettering,
            frame: text.frame.clone(),
            transform: text.transform,
            rings: frame_rings,
            balloon: Some(Balloon {
                layer: balloon.id,
                rings: outline_rings,
            }),
            target: Target::Balloon,
            link,
        })
    }

    /// The shape `target` edits for `layer`, as the tool picked it.
    fn for_target(cx: &Context, layer: LayerId, target: Target) -> Option<Self> {
        match target {
            Target::Frame => Self::of(cx, layer),
            Target::Balloon => Self::balloon(cx, layer, cx.vector_link),
        }
    }

    /// The rings the anchors edit: the frame's, or the balloon outline's.
    fn target_rings(&self) -> &[Ring] {
        match (&self.balloon, self.target) {
            (Some(balloon), Target::Balloon) => &balloon.rings,
            _ => &self.rings,
        }
    }

    /// This shape with the edited rings where the target keeps them.
    fn with_rings(&self, rings: Vec<Ring>) -> Self {
        let mut shape = self.clone();
        match (&mut shape.balloon, shape.target) {
            (Some(balloon), Target::Balloon) => balloon.rings = rings,
            _ => shape.rings = rings,
        }
        shape
    }

    /// A point of the edited path on the page: a frame's through its
    /// transform, a balloon outline's as it stands.
    fn on_page(&self, point: Point) -> Option<Point> {
        match self.target {
            Target::Frame => self.transform.map(point),
            Target::Balloon => Some(point),
        }
    }

    /// How a point of the edited path moves in its own coordinates when it
    /// moves `by` on the page, a perspective moving each place differently.
    fn shift(&self, point: Point, by: Vec2) -> Vec2 {
        match self.target {
            Target::Balloon => by,
            Target::Frame => {
                let inverse = self.transform.inverse();
                let moved =
                    inverse.and_then(|inverse| inverse.map(self.transform.map(point)? + by));
                moved.map_or(Vec2::ZERO, |moved| moved - point)
            }
        }
    }

    /// Its anchors on the page, ring by ring.
    pub fn anchors(&self) -> Vec<Point> {
        self.target_rings()
            .iter()
            .flatten()
            .filter_map(|(point, _)| self.on_page(*point))
            .collect()
    }

    /// Its outline on the page, which lies in front of the horizon as its
    /// anchors and handles do.
    pub fn outline(&self) -> BezPath {
        let path = path(self.target_rings());
        match self.target {
            Target::Frame => self
                .transform
                .map_path(&path, TOLERANCE)
                .unwrap_or_default(),
            Target::Balloon => path,
        }
    }

    /// Whether its outline draws dashed, as a balloon's guide over the
    /// printed balloon does.
    pub fn dashed(&self) -> bool {
        self.target == Target::Balloon
    }

    /// The handles of the `picked` anchors on the page, each with its
    /// anchor; a handle retracted onto its anchor is not one to drag, and
    /// only a picked anchor shows its handles, so the page stays clear.
    pub fn handles(&self, picked: &[usize]) -> Vec<(Point, Point)> {
        let mut handles = Vec::new();
        let mut first = 0;
        for ring in self.target_rings() {
            for index in 0..ring.len() {
                if picked.contains(&(first + index))
                    && let Some(anchor) = self.on_page(ring[index].0)
                {
                    for side in [Side::In, Side::Out] {
                        if let Some(handle) = handle_of(ring, index, side)
                            && handle.distance(ring[index].0) > 1e-9
                            && let Some(handle) = self.on_page(handle)
                        {
                            handles.push((anchor, handle));
                        }
                    }
                }
            }
            first += ring.len();
        }
        handles
    }

    /// The anchor nearest `at` on the page, within a handle's reach, and
    /// how far it lies.
    fn anchor_near(&self, at: Point, view: &View) -> Option<(usize, f64)> {
        let reach = view.page_length(REACH);
        self.anchors()
            .into_iter()
            .enumerate()
            .map(|(index, anchor)| (index, anchor.distance(at)))
            .filter(|(_, distance)| *distance <= reach)
            .min_by(|a, b| a.1.total_cmp(&b.1))
    }

    fn anchor_at(&self, at: Point, view: &View) -> Option<usize> {
        self.anchor_near(at, view).map(|(index, _)| index)
    }

    /// The picked anchor's handle nearest `at` on the page, within a
    /// handle's reach: its anchor and which side the handle lies on.
    fn handle_at(&self, at: Point, view: &View, picked: &[usize]) -> Option<((usize, Side), f64)> {
        let reach = view.page_length(REACH);
        let mut first = 0;
        let mut nearest: Option<((usize, Side), f64)> = None;
        for ring in self.target_rings() {
            for index in 0..ring.len() {
                if picked.contains(&(first + index)) {
                    for side in [Side::In, Side::Out] {
                        if let Some(handle) = handle_of(ring, index, side)
                            && handle.distance(ring[index].0) > 1e-9
                            && let Some(handle) = self.on_page(handle)
                        {
                            let distance = handle.distance(at);
                            if distance <= reach && nearest.is_none_or(|(_, best)| distance < best)
                            {
                                nearest = Some(((first + index, side), distance));
                            }
                        }
                    }
                }
            }
            first += ring.len();
        }
        nearest
    }

    /// The segment nearest `at` on the page, within a handle's reach: the
    /// anchors at both its ends, where it sits ring by ring, and how far
    /// along it `at` lies, for a double click to add an anchor there.
    fn segment_at(&self, at: Point, view: &View) -> Option<SegmentHit> {
        let reach = view.page_length(REACH);
        let local = match self.target {
            Target::Balloon => at,
            Target::Frame => self.transform.inverse()?.map(at)?,
        };
        let mut first = 0;
        let mut nearest: Option<(SegmentHit, f64)> = None;
        for (ring_index, ring) in self.target_rings().iter().enumerate() {
            let count = ring.len();
            for (index, &(to, segment)) in ring.iter().enumerate() {
                let before = (index + count - 1) % count;
                let from = ring[before].0;
                let curve = match segment {
                    Segment::Line => PathSeg::Line(Line::new(from, to)),
                    Segment::Cubic(a, b) => PathSeg::Cubic(CubicBez::new(from, a, b, to)),
                };
                let near = curve.nearest(local, 1e-6);
                let Some(point) = self.on_page(curve.eval(near.t)) else {
                    continue;
                };
                let distance = point.distance(at);
                if distance <= reach && nearest.is_none_or(|(_, best)| distance < best) {
                    nearest = Some((
                        ([first + before, first + index], ring_index, index, near.t),
                        distance,
                    ));
                }
            }
            first += count;
        }
        nearest.map(|(segment, _)| segment)
    }

    /// The edited rings with `anchors` moved by the page vector `by`, a
    /// cubic's handles going with the anchor they leave or reach.
    fn moved(&self, anchors: &[usize], by: Vec2) -> Vec<Ring> {
        let old = self.target_rings();
        let mut rings = old.to_vec();
        let mut first = 0;
        for (ring, old) in rings.iter_mut().zip(old) {
            let count = ring.len();
            let picked = |index: usize| anchors.contains(&(first + index));
            for (index, (point, segment)) in ring.iter_mut().enumerate() {
                let previous = (index + count - 1) % count;
                if picked(index) {
                    *point += self.shift(old[index].0, by);
                }
                if let Segment::Cubic(a, b) = segment {
                    if picked(previous) {
                        *a += self.shift(old[previous].0, by);
                    }
                    if picked(index) {
                        *b += self.shift(old[index].0, by);
                    }
                }
            }
            first += count;
        }
        rings
    }

    /// The edited rings with `anchor`'s handle on `side` moved by the page
    /// vector `by`. A smooth anchor's other handle stays aligned with the
    /// dragged one, keeping its own length, unless Alt breaks the
    /// alignment and leaves the anchor a corner.
    fn handle_moved(&self, anchor: usize, side: Side, by: Vec2, alt: bool) -> Vec<Ring> {
        let mut rings = self.target_rings().to_vec();
        let Some((ring_index, index)) = locate(&rings, anchor) else {
            return rings;
        };
        let ring = &rings[ring_index];
        let count = ring.len();
        let point = ring[index].0;
        let incoming = handle_of(ring, index, Side::In);
        let outgoing = handle_of(ring, index, Side::Out);
        let smooth = match (incoming, outgoing) {
            (Some(incoming), Some(outgoing)) => {
                let (into, out) = (point - incoming, outgoing - point);
                into.hypot() > 1e-9
                    && out.hypot() > 1e-9
                    && into.cross(out).abs() <= 1e-4 * into.hypot() * out.hypot()
                    && into.dot(out) > 0.0
            }
            _ => false,
        };
        let dragged = match side {
            Side::In => incoming,
            Side::Out => outgoing,
        };
        let Some(dragged) = dragged else {
            return rings;
        };
        let moved = dragged + self.shift(dragged, by);
        let other = match (smooth && !alt, side) {
            (true, Side::In) => outgoing.map(|outgoing| {
                let into = point - moved;
                let length = (outgoing - point).hypot();
                match into.hypot() > 1e-9 {
                    true => point + into / into.hypot() * length,
                    false => outgoing,
                }
            }),
            (true, Side::Out) => incoming.map(|incoming| {
                let out = moved - point;
                let length = (point - incoming).hypot();
                match out.hypot() > 1e-9 {
                    true => point - out / out.hypot() * length,
                    false => incoming,
                }
            }),
            _ => None,
        };
        let ring = &mut rings[ring_index];
        let next = (index + 1) % count;
        let mut set = |side: Side, handle: Point| match side {
            Side::In => {
                if let Segment::Cubic(_, b) = &mut ring[index].1 {
                    *b = handle;
                }
            }
            Side::Out => {
                if let Segment::Cubic(a, _) = &mut ring[next].1 {
                    *a = handle;
                }
            }
        };
        set(side, moved);
        if let Some(other) = other {
            set(
                match side {
                    Side::In => Side::Out,
                    Side::Out => Side::In,
                },
                other,
            );
        }
        rings
    }

    /// The op giving the text `rings` as its frame: a path keeps its fit,
    /// anchor, and inset; a box becomes a path with its fit and anchor and
    /// no inset.
    fn frame_op(&self, rings: &[Ring]) -> Option<Op> {
        let path = Path::try_from(path(rings).to_svg()).ok()?;
        let frame = match &self.frame {
            TextFrame::Path {
                fit, anchor, inset, ..
            } => TextFrame::Path {
                path,
                fit: *fit,
                anchor: *anchor,
                inset: *inset,
            },
            TextFrame::Box { fit, anchor, .. } => TextFrame::Path {
                path,
                fit: match fit {
                    Fit::Shrink => PathFit::Shrink,
                    Fit::None => PathFit::None,
                    Fit::Best => PathFit::Best,
                    Fit::Grow => return None,
                },
                anchor: *anchor,
                inset: 0.0,
            },
            TextFrame::Point => return None,
        };
        let mut frame = serde_json::to_value(frame).ok()?;
        // A merge patch switches a box to a path by clearing the box.
        frame["box"] = Value::Null;
        Some(Op::UpdateLayer {
            layer: Ref::from(self.layer),
            patch: self.lettering.patch(frame),
        })
    }

    /// The text's path frame following the balloon outline from `old` to
    /// `new`, in the same edit; `None` when the frame is no path, the
    /// outline's anchors changed count, or nothing moved. Each frame
    /// anchor and handle takes the outline's moves weighted by nearness,
    /// so the frame keeps its own shaping.
    fn adapted_frame(&self, old: &[Ring], new: &[Ring]) -> Option<Vec<Ring>> {
        if !matches!(self.frame, TextFrame::Path { .. }) || self.rings.is_empty() {
            return None;
        }
        let mut sources: Vec<(Point, Vec2)> = Vec::new();
        for (old_ring, new_ring) in old.iter().zip(new) {
            if old_ring.len() != new_ring.len() {
                return None;
            }
            for (index, ((old_point, _), (new_point, _))) in
                old_ring.iter().zip(new_ring).enumerate()
            {
                sources.push((*old_point, *new_point - *old_point));
                for side in [Side::In, Side::Out] {
                    if let (Some(before), Some(after)) = (
                        handle_of(old_ring, index, side),
                        handle_of(new_ring, index, side),
                    ) {
                        sources.push((before, after - before));
                    }
                }
            }
        }
        if sources.iter().all(|(_, delta)| *delta == Vec2::ZERO) {
            return None;
        }
        let inverse = self.transform.inverse()?;
        let adapt = |point: Point| -> Option<Point> {
            let page = self.transform.map(point)?;
            let (mut weight, mut delta) = (0.0, Vec2::ZERO);
            for (source, moved) in &sources {
                let near = 1.0 / ((page - *source).hypot2() + 1.0);
                weight += near;
                delta += *moved * near;
            }
            inverse.map(page + delta / weight)
        };
        let mut rings = self.rings.clone();
        for ring in &mut rings {
            for (point, segment) in ring {
                *point = adapt(*point).unwrap_or(*point);
                if let Segment::Cubic(a, b) = segment {
                    *a = adapt(*a).unwrap_or(*a);
                    *b = adapt(*b).unwrap_or(*b);
                }
            }
        }
        (rings != self.rings).then_some(rings)
    }

    /// The edit giving the edited path `rings`, one history step: the
    /// frame alone, or the balloon's outline and, linked, the frame
    /// following it.
    fn edit(&self, rings: &[Ring]) -> Option<Effect> {
        match (&self.balloon, self.target) {
            (Some(balloon), Target::Balloon) => {
                let outline = Path::try_from(path(rings).to_svg()).ok()?;
                let mut ops = vec![Op::UpdateLayer {
                    layer: Ref::from(balloon.layer),
                    patch: json!({ "outline": outline.as_str() }),
                }];
                if self.link
                    && let Some(frame) = self.adapted_frame(&balloon.rings, rings)
                    && let Some(op) = self.frame_op(&frame)
                {
                    ops.push(op);
                }
                Some(Effect::Edit(Edit {
                    label: "edit_balloon_outline".to_owned(),
                    ops,
                }))
            }
            _ => Some(Effect::Edit(Edit {
                label: "edit_frame".to_owned(),
                ops: vec![self.frame_op(rings)?],
            })),
        }
    }
}

/// `layer` and the layers holding it, outermost first, in `layers`.
fn ancestors(layers: &[Layer], layer: LayerId) -> Option<Vec<&Layer>> {
    for candidate in layers {
        if candidate.id == layer {
            return Some(vec![candidate]);
        }
        if let Some(mut path) = ancestors(&candidate.children, layer) {
            path.insert(0, candidate);
            return Some(path);
        }
    }
    None
}

/// Where global anchor `anchor` sits: its ring and its place in it.
fn locate(rings: &[Ring], anchor: usize) -> Option<(usize, usize)> {
    let mut first = 0;
    for (ring_index, ring) in rings.iter().enumerate() {
        if anchor < first + ring.len() {
            return Some((ring_index, anchor - first));
        }
        first += ring.len();
    }
    None
}

/// `ring`'s anchor `index`'s handle on `side`, when its segment there is
/// a cubic.
fn handle_of(ring: &Ring, index: usize, side: Side) -> Option<Point> {
    match side {
        Side::In => match ring[index].1 {
            Segment::Cubic(_, b) => Some(b),
            Segment::Line => None,
        },
        Side::Out => match ring[(index + 1) % ring.len()].1 {
            Segment::Cubic(a, _) => Some(a),
            Segment::Line => None,
        },
    }
}

/// `path`'s closed subpaths as rings. A last anchor back on its ring's first
/// is the first itself, and its segment the one closing the ring.
fn rings(path: &BezPath) -> Vec<Ring> {
    fn closed(mut ring: Ring, rings: &mut Vec<Ring>) {
        if ring.len() > 1
            && ring.last().map(|(point, _)| *point) == Some(ring[0].0)
            && let Some((_, segment)) = ring.pop()
        {
            ring[0].1 = segment;
        }
        if !ring.is_empty() {
            rings.push(ring);
        }
    }
    let mut rings = Vec::new();
    let mut ring = Ring::new();
    for element in path.elements() {
        match *element {
            PathEl::MoveTo(point) => {
                closed(std::mem::take(&mut ring), &mut rings);
                ring.push((point, Segment::Line));
            }
            PathEl::LineTo(point) => ring.push((point, Segment::Line)),
            PathEl::QuadTo(control, point) => {
                // The cubic of the same shape, its handles two thirds of
                // the way to the quadratic's control.
                let from = ring.last().map_or(point, |(point, _)| *point);
                let a = from + (control - from) * (2.0 / 3.0);
                let b = point + (control - point) * (2.0 / 3.0);
                ring.push((point, Segment::Cubic(a, b)));
            }
            PathEl::CurveTo(a, b, point) => ring.push((point, Segment::Cubic(a, b))),
            PathEl::ClosePath => closed(std::mem::take(&mut ring), &mut rings),
        }
    }
    closed(ring, &mut rings);
    rings
}

/// `rings` as a path, each closed.
fn path(rings: &[Ring]) -> BezPath {
    let to = |path: &mut BezPath, segment, point| match segment {
        Segment::Line => path.line_to(point),
        Segment::Cubic(a, b) => path.curve_to(a, b, point),
    };
    let mut path = BezPath::new();
    for ring in rings {
        let Some(&(start, closing)) = ring.first() else {
            continue;
        };
        path.move_to(start);
        for &(point, segment) in &ring[1..] {
            to(&mut path, segment, point);
        }
        if closing != Segment::Line {
            to(&mut path, closing, start);
        }
        path.close_path();
    }
    path
}

/// The one segment from `from` that replaces the two meeting at a removed
/// anchor, the first reaching it and the second leaving it for `next`: a
/// line where both were lines, else a cubic through their outer handles.
fn joined(from: Point, first: Segment, (next, second): (Point, Segment)) -> Segment {
    match (first, second) {
        (Segment::Line, Segment::Line) => Segment::Line,
        _ => Segment::Cubic(
            match first {
                Segment::Line => from,
                Segment::Cubic(control, _) => control,
            },
            match second {
                Segment::Line => next,
                Segment::Cubic(_, control) => control,
            },
        ),
    }
}

/// `rings` without `anchors`, each removed one's neighbours joined;
/// `None` when a ring would keep fewer than three.
fn removed(rings: &[Ring], anchors: &[usize]) -> Option<Vec<Ring>> {
    let mut first = 0;
    let mut kept_rings = Vec::with_capacity(rings.len());
    for ring in rings {
        let count = ring.len();
        let picked: Vec<usize> = (0..count)
            .filter(|index| anchors.contains(&(first + index)))
            .collect();
        first += count;
        if count - picked.len() < 3 && !picked.is_empty() {
            return None;
        }
        let mut kept = ring.clone();
        // From the last, so the ones before keep their places.
        for &index in picked.iter().rev() {
            let count = kept.len();
            let from = kept[(index + count - 1) % count].0;
            let next = (index + 1) % count;
            kept[next].1 = joined(from, kept[index].1, kept[next]);
            kept.remove(index);
        }
        kept_rings.push(kept);
    }
    Some(kept_rings)
}

/// `rings` with an anchor added on ring `ring_index`'s segment reaching
/// `index`, `t` of the way along it, splitting the curve without changing
/// its shape; and the new anchor's place among all anchors.
fn split(rings: &[Ring], ring_index: usize, index: usize, t: f64) -> (Vec<Ring>, usize) {
    let mut rings = rings.to_vec();
    let ring = &mut rings[ring_index];
    let count = ring.len();
    let from = ring[(index + count - 1) % count].0;
    let (to, segment) = ring[index];
    let t = t.clamp(0.001, 0.999);
    let (point, reaching, leaving) = match segment {
        Segment::Line => (from.lerp(to, t), Segment::Line, Segment::Line),
        Segment::Cubic(a, b) => {
            let curve = CubicBez::new(from, a, b, to);
            let left = curve.subsegment(0.0..t);
            let right = curve.subsegment(t..1.0);
            (
                left.p3,
                Segment::Cubic(left.p1, left.p2),
                Segment::Cubic(right.p1, right.p2),
            )
        }
    };
    ring[index].1 = leaving;
    ring.insert(index, (point, reaching));
    let first: usize = rings[..ring_index].iter().map(Vec::len).sum();
    (rings, first + index)
}

/// `rings` with `anchors` made smooth: their handles aligned along the
/// line through their neighbours, a third of the way to each, as
/// Illustrator's convert to smooth point leaves them.
fn smoothed(rings: &[Ring], anchors: &[usize]) -> Vec<Ring> {
    let mut rings = rings.to_vec();
    for &anchor in anchors {
        let Some((ring_index, index)) = locate(&rings, anchor) else {
            continue;
        };
        let ring = &mut rings[ring_index];
        let count = ring.len();
        let (previous, next) = ((index + count - 1) % count, (index + 1) % count);
        let (before, point, after) = (ring[previous].0, ring[index].0, ring[next].0);
        let along = after - before;
        if along.hypot() <= 1e-9 {
            continue;
        }
        let direction = along / along.hypot();
        let incoming = point - direction * ((point - before).hypot() / 3.0);
        let outgoing = point + direction * ((after - point).hypot() / 3.0);
        ring[index].1 = Segment::Cubic(
            match ring[index].1 {
                Segment::Cubic(a, _) => a,
                Segment::Line => before + (point - before) * (2.0 / 3.0),
            },
            incoming,
        );
        ring[next].1 = Segment::Cubic(
            outgoing,
            match ring[next].1 {
                Segment::Cubic(_, b) => b,
                Segment::Line => after - (after - point) / 3.0,
            },
        );
    }
    rings
}

/// `rings` with `anchors` made corners: their handles retracted onto
/// them, as Illustrator's convert to corner point leaves them.
fn cornered(rings: &[Ring], anchors: &[usize]) -> Vec<Ring> {
    let mut rings = rings.to_vec();
    for &anchor in anchors {
        let Some((ring_index, index)) = locate(&rings, anchor) else {
            continue;
        };
        let ring = &mut rings[ring_index];
        let count = ring.len();
        let (previous, next) = ((index + count - 1) % count, (index + 1) % count);
        let point = ring[index].0;
        ring[index].1 = Segment::Cubic(
            match ring[index].1 {
                Segment::Cubic(a, _) => a,
                Segment::Line => ring[previous].0,
            },
            point,
        );
        ring[next].1 = Segment::Cubic(
            point,
            match ring[next].1 {
                Segment::Cubic(_, b) => b,
                Segment::Line => ring[next].0,
            },
        );
    }
    rings
}

/// A press: on the selected text's anchor, handle, or segment, a drag of
/// what it picks, a double click on a segment adding an anchor there; on
/// another text, that text selected; else a marquee over the selected
/// text's anchors.
pub(crate) fn press(cx: &Context, sample: Sample, target: Target) -> Press {
    let at = sample.page;
    let additive = sample.modifiers.shift();
    let selected = cx
        .selection
        .single()
        .and_then(|layer| Shape::for_target(cx, layer, target));
    if let Some(shape) = &selected {
        let current = cx.selection.anchors();
        if sample.clicks >= 2
            && shape.anchor_at(at, cx.view).is_none()
            && let Some((_, ring_index, index, t)) = shape.segment_at(at, cx.view)
        {
            let (rings, added) = split(shape.target_rings(), ring_index, index, t);
            return Press {
                gesture: None,
                effects: shape.edit(&rings).into_iter().collect(),
                anchors: Some(vec![added]),
            };
        }
        // A handle nearer the press than any anchor drags; an anchor
        // nearer drags itself, a short handle not stealing its press.
        if let Some(((anchor, side), distance)) = shape.handle_at(at, cx.view, current)
            && shape
                .anchor_near(at, cx.view)
                .is_none_or(|(_, anchor_distance)| distance < anchor_distance)
        {
            return Press {
                gesture: Some(Gesture::Reshape(Reshape {
                    shape: shape.clone(),
                    anchors: current.to_vec(),
                    handle: Some((anchor, side)),
                    alt: sample.modifiers.alt(),
                    start: at,
                    current: at,
                })),
                effects: Vec::new(),
                anchors: None,
            };
        }
        let picked = match shape.anchor_at(at, cx.view) {
            Some(anchor) if additive || !current.contains(&anchor) => {
                Some(with(if additive { current } else { &[] }, [anchor]))
            }
            Some(_) => Some(current.to_vec()),
            None => shape
                .segment_at(at, cx.view)
                .map(|(ends, _, _, _)| with(if additive { current } else { &[] }, ends)),
        };
        if let Some(picked) = picked {
            return Press {
                gesture: Some(Gesture::Reshape(Reshape {
                    shape: shape.clone(),
                    anchors: picked.clone(),
                    handle: None,
                    alt: sample.modifiers.alt(),
                    start: at,
                    current: at,
                })),
                effects: Vec::new(),
                anchors: Some(picked),
            };
        }
    }
    // Inside the edited frame a press marquees; inside a balloon, whose
    // outline holds every text in it, only inside the selected text
    // itself, so another text in the balloon can still be picked.
    let inside = selected.as_ref().is_some_and(|shape| match target {
        Target::Frame => shape.outline().contains(at),
        Target::Balloon => cx
            .snapshot
            .control(shape.layer)
            .is_some_and(|control| control.contains(at)),
    });
    // Another text under the press is selected, whatever its frame: the
    // balloon tool edits point text's balloon too.
    let other = cx
        .snapshot
        .controls()
        .iter()
        .rev()
        .filter(|control| control.picks && !control.locked && control.contains(at))
        .find(|control| {
            cx.snapshot
                .layer(control.layer)
                .is_some_and(|layer| Lettering::of(&layer.content).is_some())
        })
        .map(|control| control.layer)
        .filter(|layer| Some(*layer) != selected.as_ref().map(|shape| shape.layer));
    if let (Some(layer), false) = (other, inside) {
        return Press::answers(vec![Effect::Selection(vec![layer])]);
    }
    match selected {
        Some(shape) => Press::starts(Gesture::Pick(Pick {
            shape,
            start: at,
            current: at,
            before: match additive {
                true => cx.selection.anchors().to_vec(),
                false => Vec::new(),
            },
            inside,
        })),
        None => Press::answers(vec![Effect::Selection(Vec::new())]),
    }
}

/// `anchors` with `more` added, each once.
fn with(anchors: &[usize], more: impl IntoIterator<Item = usize>) -> Vec<usize> {
    let mut anchors = anchors.to_vec();
    for anchor in more {
        if !anchors.contains(&anchor) {
            anchors.push(anchor);
        }
    }
    anchors
}

/// The selected shape for `target`, with its picked anchors that still
/// sit on it.
fn picked_shape(cx: &Context, target: Target) -> Option<(Shape, Vec<usize>)> {
    let shape = Shape::for_target(cx, cx.selection.single()?, target)?;
    let total: usize = shape.target_rings().iter().map(Vec::len).sum();
    let picked = cx
        .selection
        .anchors()
        .iter()
        .copied()
        .filter(|anchor| *anchor < total)
        .collect();
    Some((shape, picked))
}

/// The edit removing the selected path's picked anchors; nothing when a
/// ring would keep fewer than three, so Delete never opens or loses a path.
pub(crate) fn delete(cx: &Context, target: Target) -> Vec<Effect> {
    picked_shape(cx, target)
        .and_then(|(shape, picked)| shape.edit(&removed(shape.target_rings(), &picked)?))
        .into_iter()
        .collect()
}

/// What a vector button does to the selected path's picked anchors, and
/// the anchors it leaves picked, when it changes them.
pub(crate) fn action(
    cx: &Context,
    target: Target,
    action: VectorAction,
) -> (Vec<Effect>, Option<Vec<usize>>) {
    let Some((shape, picked)) = picked_shape(cx, target) else {
        return (Vec::new(), None);
    };
    let rings = shape.target_rings();
    let (next, anchors) = match action {
        VectorAction::Smooth if !picked.is_empty() => (smoothed(rings, &picked), None),
        VectorAction::Corner if !picked.is_empty() => (cornered(rings, &picked), None),
        VectorAction::Add => {
            // The segment after the first picked anchor, or the longest
            // segment with none picked, split in its middle.
            let (ring_index, index) = match picked.first().and_then(|anchor| locate(rings, *anchor))
            {
                Some((ring_index, index)) => (ring_index, (index + 1) % rings[ring_index].len()),
                None => {
                    let mut longest = (0, 0);
                    let mut length = -1.0;
                    for (ring_index, ring) in rings.iter().enumerate() {
                        for index in 0..ring.len() {
                            let from = ring[(index + ring.len() - 1) % ring.len()].0;
                            let span = from.distance(ring[index].0);
                            if span > length {
                                length = span;
                                longest = (ring_index, index);
                            }
                        }
                    }
                    longest
                }
            };
            let (next, added) = split(rings, ring_index, index, 0.5);
            (next, Some(vec![added]))
        }
        VectorAction::Delete => match removed(rings, &picked) {
            Some(next) if !picked.is_empty() => (next, Some(Vec::new())),
            _ => return (Vec::new(), None),
        },
        _ => return (Vec::new(), None),
    };
    if next == rings {
        return (Vec::new(), anchors);
    }
    (shape.edit(&next).into_iter().collect(), anchors)
}

/// The edit moving the selected path's picked anchors `by` page pixels,
/// as an arrow key does; nothing with none picked.
pub(crate) fn nudge(cx: &Context, target: Target, by: Vec2) -> Vec<Effect> {
    let Some((shape, picked)) = picked_shape(cx, target) else {
        return Vec::new();
    };
    if picked.is_empty() || by == Vec2::ZERO {
        return Vec::new();
    }
    shape.edit(&shape.moved(&picked, by)).into_iter().collect()
}

/// Picked anchors, or one picked anchor's handle, dragged from `start` to
/// `current`, in page points. One drag is one history step, and cancelling
/// it leaves nothing.
pub(crate) struct Reshape {
    shape: Shape,
    anchors: Vec<usize>,
    handle: Option<(usize, Side)>,
    alt: bool,
    start: Point,
    current: Point,
}

impl Reshape {
    pub fn current(&self) -> Point {
        self.current
    }

    pub fn moved(&mut self, samples: &[Sample]) {
        if let Some(last) = samples.last() {
            self.current = last.page;
            // Alt at any point of the drag breaks the alignment for
            // the rest of it, as Photoshop's convert point does.
            self.alt = self.alt || last.modifiers.alt();
        }
    }

    /// The edited rings where the drag puts them.
    fn rings(&self) -> Vec<Ring> {
        let by = self.current - self.start;
        match self.handle {
            Some((anchor, side)) => self.shape.handle_moved(anchor, side, by, self.alt),
            None => self.shape.moved(&self.anchors, by),
        }
    }

    /// The edit the drag leaves, if it moved.
    pub fn finish(self) -> Vec<Effect> {
        if self.current == self.start {
            return Vec::new();
        }
        self.shape.edit(&self.rings()).into_iter().collect()
    }

    /// The path where the drag puts it, with its anchors and handles.
    pub fn preview(&self, overlay: &mut Overlay) {
        let moved = self.shape.with_rings(self.rings());
        overlay.anchors(
            &moved.outline(),
            &moved.anchors(),
            &self.anchors,
            &moved.handles(&self.anchors),
            moved.dashed(),
        );
    }

    pub fn cursor(&self) -> CursorIcon {
        CursorIcon::Default
    }
}

/// A marquee over the selected path's anchors, from where it started to
/// where it is, in page points; a click outside the path drops the text.
pub(crate) struct Pick {
    shape: Shape,
    start: Point,
    current: Point,
    /// The anchors kept with Shift held.
    before: Vec<usize>,
    inside: bool,
}

impl Pick {
    pub fn rect(&self) -> Rect {
        Rect::from_points(self.start, self.current)
    }

    pub fn moved(&mut self, samples: &[Sample]) {
        if let Some(last) = samples.last() {
            self.current = last.page;
        }
    }

    /// The anchors it encloses, with those kept with Shift.
    pub fn picked(&self) -> Vec<usize> {
        let rect = self.rect();
        let enclosed = self
            .shape
            .anchors()
            .into_iter()
            .enumerate()
            .filter(|(_, anchor)| rect.contains(*anchor))
            .map(|(index, _)| index);
        with(&self.before, enclosed)
    }

    /// A click outside the path drops the text.
    pub fn finish(self, view: &View) -> Vec<Effect> {
        let rect = self.rect();
        let click = rect.width().max(rect.height()) <= view.page_length(REACH) * 0.5;
        match click && !self.inside {
            true => vec![Effect::Selection(Vec::new())],
            false => Vec::new(),
        }
    }

    pub fn preview(&self, overlay: &mut Overlay) {
        overlay.marquee(self.rect());
    }
}
