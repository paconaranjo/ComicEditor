//! Fonts the user imported: files in ComicEditor's own `fonts` folder,
//! registered into the library without installing them in the system, so a
//! portable copy carries its fonts with it.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::LazyLock,
};

use anyhow::{Context, Result, bail, ensure};
use parking_lot::Mutex;

use super::{FontFamily, library};

/// Extensions an imported font file may have.
pub const EXTENSIONS: [&str; 3] = ["ttf", "otf", "ttc"];

/// Files already registered, by path and size, so rescanning the folder
/// only registers what is new.
static REGISTERED: LazyLock<Mutex<HashSet<(PathBuf, u64)>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

/// The imported families by normalized name, and the file each came from.
static FAMILIES: LazyLock<Mutex<Vec<FontFamily>>> = LazyLock::new(|| Mutex::new(Vec::new()));

/// ComicEditor's `fonts` folder: beside the store in the folder chosen in
/// Options or the portable root, else in the OS cache folder's
/// `ComicEditor`, where the store lives too.
pub fn folder() -> PathBuf {
    if let Some(chosen) = koharu_config::get::<koharu_config::StorageConfig>()
        .ok()
        .and_then(|storage| storage.folder())
    {
        return chosen.join("fonts");
    }
    if let Some(root) = koharu_runtime::root() {
        return root.join("fonts");
    }
    dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("ComicEditor")
        .join("fonts")
}

/// Registers every font file in the folder that is not registered yet and
/// refreshes the imported family list. A file that holds no usable face is
/// skipped with a warning, not an error: the folder is the user's to fill.
pub fn scan() -> Vec<FontFamily> {
    let folder = folder();
    let mut seen = HashSet::new();
    if let Ok(entries) = std::fs::read_dir(&folder) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !is_font_file(&path) {
                continue;
            }
            let size = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
            seen.insert((path.clone(), size));
            if REGISTERED.lock().contains(&(path.clone(), size)) {
                continue;
            }
            match register_file(&path) {
                Ok(()) => {
                    REGISTERED.lock().insert((path, size));
                }
                Err(error) => {
                    tracing::warn!("skipping imported font {}: {error:#}", path.display());
                    REGISTERED.lock().insert((path, size));
                }
            }
        }
    }
    // A deleted file's family leaves the list; its faces stay registered
    // until restart, which only means open texts keep rendering.
    let mut families = FAMILIES.lock();
    families.retain(|family| {
        family
            .file
            .as_ref()
            .is_some_and(|file| seen.iter().any(|(path, _)| path.ends_with(file)))
    });
    families.clone()
}

fn register_file(path: &Path) -> Result<()> {
    let data = std::fs::read(path).with_context(|| format!("couldn't read {}", path.display()))?;
    let file = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned());
    let registered = library::with(|library| library.register_imported(data, file.clone()));
    let mut families = FAMILIES.lock();
    for family in registered? {
        if !families
            .iter()
            .any(|known| super::normalize(&known.name) == super::normalize(&family.name))
        {
            families.push(family);
        }
    }
    Ok(())
}

/// Copies `paths` into the fonts folder, validating each holds usable
/// faces, and registers them. Gives back how many were imported; a file
/// already there under the same name is left as it is and not counted.
pub fn import(paths: &[PathBuf]) -> Result<u32> {
    let folder = folder();
    std::fs::create_dir_all(&folder)
        .with_context(|| format!("couldn't create {}", folder.display()))?;
    let mut imported = 0;
    for path in paths {
        ensure!(
            is_font_file(path),
            "{} is not a .ttf, .otf or .ttc font",
            path.display()
        );
        let name = path
            .file_name()
            .with_context(|| format!("{} has no file name", path.display()))?;
        let target = folder.join(name);
        if target.exists() {
            continue;
        }
        // Validate before copying, so a broken file never lands in the folder.
        let data =
            std::fs::read(path).with_context(|| format!("couldn't read {}", path.display()))?;
        library::with(|library| library.check_faces(&data))?;
        std::fs::write(&target, &data)
            .with_context(|| format!("couldn't write {}", target.display()))?;
        imported += 1;
    }
    scan();
    Ok(imported)
}

/// Deletes an imported font file by name. Only a plain file name inside the
/// fonts folder is accepted, so nothing outside it can be removed.
pub fn delete(file: &str) -> Result<()> {
    let name = Path::new(file)
        .file_name()
        .filter(|name| name.to_string_lossy() == file)
        .with_context(|| format!("{file:?} is not an imported font file name"))?;
    let path = folder().join(name);
    ensure!(is_font_file(&path), "{file:?} is not a font file");
    std::fs::remove_file(&path).with_context(|| format!("couldn't delete {}", path.display()))?;
    REGISTERED.lock().retain(|(known, _)| known != &path);
    FAMILIES
        .lock()
        .retain(|family| family.file.as_deref() != Some(file));
    Ok(())
}

fn is_font_file(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            EXTENSIONS
                .iter()
                .any(|known| known.eq_ignore_ascii_case(extension))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_font_extensions_count() {
        assert!(is_font_file(Path::new("AnimeAce.ttf")));
        assert!(is_font_file(Path::new("Bangers.OTF")));
        assert!(is_font_file(Path::new("collection.ttc")));
        assert!(!is_font_file(Path::new("notes.txt")));
        assert!(!is_font_file(Path::new("font")));
    }

    #[test]
    fn delete_refuses_paths_outside_the_folder() {
        assert!(delete("../ComicEditor.exe").is_err());
        assert!(delete("sub/font.ttf").is_err());
        assert!(delete("font.exe").is_err());
    }
}
