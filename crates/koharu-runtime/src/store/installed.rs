use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::path::{Component, Path, PathBuf};

/// One downloaded model package in the store, with its size on disk.
#[derive(Clone, Debug, Serialize, specta::Type)]
pub struct InstalledModel {
    /// Stable store-relative identifier, also used to uninstall it.
    pub id: String,
    pub name: String,
    pub size_bytes: u64,
}

fn size(path: &Path) -> u64 {
    let Ok(entries) = fs_err::read_dir(path) else {
        return 0;
    };
    entries
        .flatten()
        .map(|e| {
            let path = e.path();
            if path.is_dir() {
                size(&path)
            } else {
                e.metadata().map(|m| m.len()).unwrap_or(0)
            }
        })
        .sum()
}

fn collect(root: &Path, parent: &Path, out: &mut Vec<InstalledModel>) {
    let Ok(entries) = fs_err::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() || entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let Ok(id) = path.strip_prefix(root) else {
            continue;
        };
        let id = id.to_string_lossy().replace('\\', "/");
        let raw = entry.file_name().to_string_lossy().into_owned();
        out.push(InstalledModel {
            name: raw.replace("--", "/"),
            size_bytes: size(&path),
            id,
        });
    }
}

/// Downloaded model packages only: Hugging Face models/datasets and GitHub
/// release archives. Runtime packages (CUDA, torch, llama.cpp) are not
/// models and are never listed or removed here.
pub fn list_installed() -> Vec<InstalledModel> {
    let root = super::root();
    let mut out = Vec::new();
    collect(root, &root.join("huggingface").join("models"), &mut out);
    collect(root, &root.join("huggingface").join("datasets"), &mut out);
    collect(root, &root.join("github"), &mut out);
    out.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes).then(a.name.cmp(&b.name)));
    out
}

fn target(root: &Path, id: &str) -> Result<PathBuf> {
    let parts: Vec<&str> = id.split('/').collect();
    ensure!(
        matches!(
            parts.as_slice(),
            ["huggingface", "models" | "datasets", _] | ["github", _]
        ),
        "not an installed model"
    );
    ensure!(
        parts
            .iter()
            .all(|part| !part.is_empty() && !part.starts_with('.') && !part.contains('\\')),
        "not an installed model"
    );
    let mut path = root.to_path_buf();
    for part in parts {
        path.push(part);
    }
    ensure!(
        path.components()
            .all(|c| !matches!(c, Component::ParentDir)),
        "not an installed model"
    );
    Ok(path)
}

/// Removes one installed model package. It can be downloaded again on use.
pub async fn uninstall(id: &str) -> Result<()> {
    let path = target(super::root(), id)?;
    ensure!(path.is_dir(), "model is not installed");
    super::remove::remove(&path)
        .await
        .context("couldn't uninstall the model")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_model_folders_can_be_removed() {
        let root = Path::new("/store");
        assert!(target(root, "huggingface/models/owner--model").is_ok());
        assert!(target(root, "github/mangajanai").is_ok());
        assert!(target(root, "cuda/1").is_err());
        assert!(target(root, "huggingface/models/../cuda").is_err());
        assert!(target(root, "../models").is_err());
    }
}
