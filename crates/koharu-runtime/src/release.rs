//! A file inside a pinned release archive, downloaded on first use and
//! verified by SHA-256: the archive's, and the file's own. The archive
//! stays in the store, so a second file from it costs no second download.

use std::{
    fs::File,
    io::{Read, Write},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};

use crate::{store, transfer};

/// One file of a release archive, pinned by both hashes.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct ReleaseArchive {
    /// Store folder under `github/`, e.g. `owner/repo/tag`.
    folder: &'static str,
    url: &'static str,
    archive_sha256: &'static str,
    entry: &'static str,
    entry_sha256: &'static str,
}

impl ReleaseArchive {
    #[must_use]
    pub const fn new(
        folder: &'static str,
        url: &'static str,
        archive_sha256: &'static str,
        entry: &'static str,
        entry_sha256: &'static str,
    ) -> Self {
        Self {
            folder,
            url,
            archive_sha256,
            entry,
            entry_sha256,
        }
    }

    /// The entry's path in the store, fetched and extracted first if the
    /// store doesn't hold it verified.
    pub async fn resolve(&self) -> Result<PathBuf> {
        let target = self.path();
        if verified(&target, self.entry_sha256) {
            return Ok(target);
        }
        let archive = self.archive().await?;
        let entry = self.entry;
        store::put(
            &target,
            target.clone(),
            |path| verified(path, self.entry_sha256),
            move |stage| async move {
                let staged = stage.join(entry);
                extract(&archive, entry, &staged)?;
                Ok(staged)
            },
        )
        .await
    }

    /// The archive itself in the store, downloaded and verified once.
    async fn archive(&self) -> Result<PathBuf> {
        let name = self.url.rsplit('/').next().unwrap_or(self.url);
        let target = store::root().join("github").join(self.folder).join(name);
        let url = self.url;
        store::put(
            &target,
            target.clone(),
            |path| verified(path, self.archive_sha256),
            move |stage| async move {
                let staged = stage.join(name);
                transfer::fetch(url, &staged).await?;
                Ok(staged)
            },
        )
        .await
        .with_context(|| format!("failed to download {name}"))
    }

    fn path(&self) -> PathBuf {
        store::root()
            .join("github")
            .join(self.folder)
            .join(self.entry)
    }
}

/// Whether `path` is a file whose SHA-256 is `expected`.
fn verified(path: &Path, expected: &str) -> bool {
    sha256(path).is_ok_and(|hash| hash == expected)
}

fn sha256(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// The one named entry of a zip archive, written to `destination`. The
/// name must match exactly; nothing else in the archive is touched.
fn extract(archive: &Path, entry: &str, destination: &Path) -> Result<()> {
    ensure!(
        !entry.contains(['/', '\\']) && entry != "..",
        "release entry {entry} is not a plain file name"
    );
    let mut zip = zip::ZipArchive::new(File::open(archive)?)
        .with_context(|| format!("{} is not a readable zip", archive.display()))?;
    let mut source = zip
        .by_name(entry)
        .with_context(|| format!("{entry} is not in {}", archive.display()))?;
    let mut out = File::create(destination)?;
    std::io::copy(&mut source, &mut out)?;
    out.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_only_the_named_entry_and_hashes_it() {
        let folder = tempfile::tempdir().unwrap();
        let archive = folder.path().join("models.zip");
        {
            let mut zip = zip::ZipWriter::new(File::create(&archive).unwrap());
            zip.start_file("wanted.onnx", zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(b"weights").unwrap();
            zip.start_file("other.onnx", zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(b"nope").unwrap();
            zip.finish().unwrap();
        }
        let out = folder.path().join("wanted.onnx");
        extract(&archive, "wanted.onnx", &out).unwrap();
        assert_eq!(std::fs::read(&out).unwrap(), b"weights");
        assert!(
            verified(
                &out,
                "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
            ) == false
        );
        assert_eq!(
            sha256(&out).unwrap(),
            format!("{:x}", Sha256::digest(b"weights"))
        );
        assert!(extract(&archive, "../wanted.onnx", &out).is_err());
    }
}
