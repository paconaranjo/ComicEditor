//! Koharu's scene graph: Photoshop's layers, a page background, and the parts
//! of a manga page as typed kinds. The README is the design.

mod case;
mod change;
mod color;
mod corrections;
mod edit;
mod error;
mod ids;
mod kinds;
mod layer;
mod migrations;
mod project;
mod query;
mod session;
mod store;
mod text;
mod tiles;
mod values;

pub use case::{TextCase, recase};
pub use change::{Change, Created, History, PageChanges};
pub use color::{Color, Rgba};
pub use corrections::{CorrectionField, CorrectionRule, apply_corrections};
pub use edit::{Edit, Op};
pub use error::{Error, Result};
pub use icu_locale_core::{LanguageIdentifier, subtags::Script};
pub use ids::{Hash, LayerId, PageId, ProjectId, Ref, Revision, Uuid};
pub use kinds::*;
pub use layer::{Attributes, Layer, NewLayer, PixelFormat};
pub use project::{
    Background, GlossaryTerm, MemoryEntry, Meta, Page, Project, Reference, ReferenceAlignment,
    ReferenceColor, ReferenceTransfer, locked_inside,
};
pub use query::{Answer, PageSummary, ProjectAnswer, Query};
pub use session::{EXTENSION, Session};
pub use text::{
    Bend, CharStyle, Emphasis, Face, Kernel, Orientation, RichText, Span, Text, TextStyle, Warp,
    WarpStyle,
};
pub use tiles::{Tile, Tiles};
pub use values::*;
