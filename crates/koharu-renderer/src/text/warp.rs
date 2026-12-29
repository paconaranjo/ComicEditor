//! A text's curve: the envelope its glyph outlines deform through, after
//! arrange and before its projection, as Photoshop's Warp Text bends a
//! block. The envelope is over the box the text composed in; a point's
//! place along the line is `u`, across it `v`, both 0 to 1 in the box.
//!
//! The shape is an approximation of Photoshop's, not yet measured against
//! its renders: an arc lifts the middle by half the box's height at a bend
//! of 100 and stretches letters there, a wave displaces by a sine of one
//! period. Vertical text swaps the axes, the column arching sideways.

use koharu_scene::{Warp, WarpStyle};
use kurbo::{BezPath, PathEl, Point, Rect};

/// `warp`'s envelope over `bounds`, the box the text composed in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Envelope {
    warp: Warp,
    bounds: Rect,
    vertical: bool,
}

impl Envelope {
    pub(crate) fn new(warp: Warp, bounds: Rect, vertical: bool) -> Self {
        Self {
            warp,
            bounds,
            vertical,
        }
    }

    /// Where `point`, in the text's own coordinates, lands on the curve.
    pub(crate) fn map(&self, point: Point) -> Point {
        let bend = f64::from(self.warp.bend) / 100.0;
        if bend == 0.0 {
            return point;
        }
        let (along, across, length, depth) = match self.vertical {
            false => (
                point.x - self.bounds.x0,
                point.y - self.bounds.y0,
                self.bounds.width(),
                self.bounds.height(),
            ),
            true => (
                point.y - self.bounds.y0,
                point.x - self.bounds.x0,
                self.bounds.height(),
                self.bounds.width(),
            ),
        };
        if length <= 0.0 || depth <= 0.0 {
            return point;
        }
        let u = (along / length).clamp(0.0, 1.0);
        let (shift, stretch) = self.bend(u, depth);
        let across = depth / 2.0 + (across - depth / 2.0) * stretch + shift;
        match self.vertical {
            false => Point::new(point.x, self.bounds.y0 + across),
            true => Point::new(self.bounds.x0 + across, point.y),
        }
    }

    /// How far across, and how stretched, the envelope is at `u` along it.
    fn bend(&self, u: f64, depth: f64) -> (f64, f64) {
        let bend = f64::from(self.warp.bend) / 100.0;
        let up = match self.vertical {
            false => -1.0,
            true => 1.0,
        };
        match self.warp.style {
            // A bell: nothing at the ends, most in the middle, where the
            // letters also stretch across the line. Positive bends up in
            // horizontal text, so across shrinks; a vertical column arches
            // the other way, to the right.
            WarpStyle::Arc => {
                let bell = 1.0 - (2.0 * u - 1.0).powi(2);
                (
                    up * bend * depth * 0.5 * bell,
                    1.0 + bend.abs() * 0.5 * bell,
                )
            }
            WarpStyle::Wave => (
                up * bend * depth * 0.35 * (std::f64::consts::TAU * u).sin(),
                1.0,
            ),
        }
    }

    /// Where `point`, on the curve, stood before it bent: the inverse of
    /// `map`, for a press or caret on curved text. The envelope never moves
    /// a point along the line, so `u` reads straight off it and only the
    /// across place undoes its shift and stretch.
    pub(crate) fn inverse(&self, point: Point) -> Point {
        if f64::from(self.warp.bend) == 0.0 {
            return point;
        }
        let (along, across, length, depth) = match self.vertical {
            false => (
                point.x - self.bounds.x0,
                point.y - self.bounds.y0,
                self.bounds.width(),
                self.bounds.height(),
            ),
            true => (
                point.y - self.bounds.y0,
                point.x - self.bounds.x0,
                self.bounds.height(),
                self.bounds.width(),
            ),
        };
        if length <= 0.0 || depth <= 0.0 {
            return point;
        }
        let u = (along / length).clamp(0.0, 1.0);
        let (shift, stretch) = self.bend(u, depth);
        let across = depth / 2.0 + (across - depth / 2.0 - shift) / stretch;
        match self.vertical {
            false => Point::new(point.x, self.bounds.y0 + across),
            true => Point::new(self.bounds.x0 + across, point.y),
        }
    }

    /// `path` on the curve, flattened to `tolerance` in the text's units,
    /// as the envelope bends its straight lines.
    pub(crate) fn map_path(&self, path: &BezPath, tolerance: f64) -> BezPath {
        let mut mapped = BezPath::new();
        kurbo::flatten(path.iter(), tolerance, |element| {
            mapped.push(match element {
                PathEl::MoveTo(point) => PathEl::MoveTo(self.map(point)),
                PathEl::LineTo(point) => PathEl::LineTo(self.map(point)),
                other => other,
            });
        });
        mapped
    }

    /// The box `rect` covers on the curve, sampled over it: the envelope's
    /// extremes fall inside the box, not only at its corners.
    pub(crate) fn map_rect(&self, rect: Rect) -> Rect {
        const STEPS: usize = 32;
        let mut bounds: Option<Rect> = None;
        for along in 0..=STEPS {
            for across in 0..=4 {
                let point = Point::new(
                    rect.x0 + rect.width() * along as f64 / STEPS as f64,
                    rect.y0 + rect.height() * across as f64 / 4.0,
                );
                let point = self.map(point);
                bounds = Some(match bounds {
                    Some(bounds) => bounds.union_pt(point),
                    None => Rect::from_points(point, point),
                });
            }
        }
        bounds.unwrap_or(rect)
    }
}

#[cfg(test)]
mod tests {
    use koharu_scene::Bend;

    use super::*;

    fn envelope(style: WarpStyle, bend: f64, vertical: bool) -> Envelope {
        Envelope::new(
            Warp {
                style,
                bend: Bend::try_from(bend).expect("in range"),
            },
            Rect::new(0.0, 0.0, 200.0, 40.0),
            vertical,
        )
    }

    #[test]
    fn an_arc_lifts_the_middle_and_leaves_the_ends() {
        let arc = envelope(WarpStyle::Arc, 100.0, false);
        assert_eq!(arc.map(Point::new(0.0, 20.0)), Point::new(0.0, 20.0));
        assert_eq!(arc.map(Point::new(200.0, 20.0)), Point::new(200.0, 20.0));
        // The middle rises by half the box's height, and stretches: its
        // top and bottom land farther apart than the box is tall.
        assert_eq!(arc.map(Point::new(100.0, 20.0)), Point::new(100.0, 0.0));
        let top = arc.map(Point::new(100.0, 0.0)).y;
        let bottom = arc.map(Point::new(100.0, 40.0)).y;
        assert!(bottom - top > 40.0, "{top}..{bottom}");
        // A negative bend arches down instead.
        let down = envelope(WarpStyle::Arc, -100.0, false);
        assert_eq!(down.map(Point::new(100.0, 20.0)), Point::new(100.0, 40.0));
        // The deformed box holds the curve.
        assert!(arc.map_rect(Rect::new(0.0, 0.0, 200.0, 40.0)).y0 < 0.0);
    }

    #[test]
    fn a_wave_crosses_at_the_ends_and_middle() {
        let wave = envelope(WarpStyle::Wave, 100.0, false);
        for x in [0.0, 100.0, 200.0] {
            assert!((wave.map(Point::new(x, 20.0)).y - 20.0).abs() < 1e-9, "{x}");
        }
        assert!(wave.map(Point::new(50.0, 20.0)).y < 20.0);
        assert!(wave.map(Point::new(150.0, 20.0)).y > 20.0);
    }

    #[test]
    fn a_vertical_column_arches_sideways() {
        let arc = Envelope::new(
            Warp {
                style: WarpStyle::Arc,
                bend: Bend::try_from(100.0).expect("in range"),
            },
            Rect::new(0.0, 0.0, 40.0, 200.0),
            true,
        );
        assert_eq!(arc.map(Point::new(20.0, 0.0)), Point::new(20.0, 0.0));
        assert_eq!(arc.map(Point::new(20.0, 100.0)), Point::new(40.0, 100.0));
    }

    #[test]
    fn the_inverse_undoes_the_curve() {
        for style in [WarpStyle::Arc, WarpStyle::Wave] {
            for bend in [-100.0, -50.0, 50.0, 100.0] {
                let envelope = envelope(style, bend, false);
                for point in [
                    Point::new(0.0, 20.0),
                    Point::new(50.0, 0.0),
                    Point::new(100.0, 40.0),
                    Point::new(175.0, 10.0),
                ] {
                    let back = envelope.inverse(envelope.map(point));
                    assert!(
                        (back.x - point.x).abs() < 1e-9 && (back.y - point.y).abs() < 1e-9,
                        "{style:?} {bend} {point:?} -> {back:?}"
                    );
                }
            }
        }
        let vertical = Envelope::new(
            Warp {
                style: WarpStyle::Wave,
                bend: Bend::try_from(75.0).expect("in range"),
            },
            Rect::new(0.0, 0.0, 40.0, 200.0),
            true,
        );
        let point = Point::new(10.0, 50.0);
        let back = vertical.inverse(vertical.map(point));
        assert!((back.x - point.x).abs() < 1e-9 && (back.y - point.y).abs() < 1e-9);
    }

    #[test]
    fn a_bend_of_zero_is_straight() {
        let straight = envelope(WarpStyle::Arc, 0.0, false);
        assert_eq!(
            straight.map(Point::new(100.0, 20.0)),
            Point::new(100.0, 20.0)
        );
    }
}
