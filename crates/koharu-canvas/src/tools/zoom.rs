//! Photoshop's Zoom tool: a click steps in with the clicked point centred,
//! Alt-click steps out, and dragging a frame fills the view with it.

use kurbo::{Rect, Shape as _};

use crate::{
    Effect,
    draw::overlay::Overlay,
    gesture::{Context, Gesture, GestureLook, Press},
    view::Sample,
};

/// How far a click steps, in or out.
const STEP: f64 = 2.0;

/// How far the pointer may wander, in viewport pixels, and still count as
/// a click rather than a frame.
const CLICK: f64 = 4.0;

pub(crate) fn press(sample: Sample) -> Press {
    Press::starts(Gesture::Zoom(Zoom {
        from: sample,
        to: sample,
    }))
}

pub(crate) struct Zoom {
    from: Sample,
    to: Sample,
}

impl Zoom {
    pub fn moved(&mut self, samples: &[Sample]) {
        if let Some(last) = samples.last() {
            self.to = *last;
        }
    }

    fn rect(&self) -> Rect {
        Rect::from_points(self.from.page, self.to.page)
    }

    fn framed(&self, cx: &Context) -> bool {
        let wander = (self.to.screen - self.from.screen).hypot();
        wander > CLICK * cx.view.scale() && !self.rect().is_zero_area()
    }

    pub fn finish(self, cx: &Context) -> Vec<Effect> {
        let camera = match self.framed(cx) {
            true => cx.view.framing(self.rect()),
            false => {
                let factor = match self.from.modifiers.alt() {
                    true => 1.0 / STEP,
                    false => STEP,
                };
                cx.view.zoom_centred(self.from.screen, factor)
            }
        };
        vec![Effect::Camera(camera)]
    }

    pub fn preview(&self, cx: &Context, overlay: &mut Overlay) {
        if self.framed(cx) {
            overlay.ants(&self.rect().to_path(0.1));
        }
    }

    pub fn look(&self) -> GestureLook {
        GestureLook::Rect(self.rect())
    }
}
