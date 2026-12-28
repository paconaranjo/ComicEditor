use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

use super::{Host, extract};
use crate::{Backend, store};

/// One of Koharu's own builds of a native library, released on GitHub as
/// one archive per platform and backend.
pub(super) struct Release {
    /// The GitHub repository the release is in.
    pub(super) repository: &'static str,
    /// The store folder its versions go in. A start keeps one version per
    /// folder, so two packages released from one repository need two.
    pub(super) package: &'static str,
    pub(super) tag: &'static str,
    /// The archive's files the store keeps.
    pub(super) files: &'static [&'static str],
    /// The SHA-256 of each archive, by file name, as the release publishes
    /// it. It changes with `tag`: an archive with no entry here is refused
    /// rather than downloaded unverified.
    pub(super) digests: &'static [(&'static str, &'static str)],
}

impl Release {
    /// The folder of this version, with one archive per platform and backend
    /// in it.
    pub(super) fn version(&self) -> PathBuf {
        store::root().join(self.package).join(self.tag)
    }

    /// The folder of the archive for `host` and `backend`.
    pub(super) fn folder(&self, host: Host, backend: Backend) -> PathBuf {
        let (triple, variant): (&str, &str) = (host.into(), backend.into());
        self.version().join(format!("{triple}-{variant}"))
    }

    /// Downloads the archive for `host` and `backend`, named
    /// `{triple}-{variant}.tar.gz`, which is complete when `complete` says so.
    pub(super) async fn download(
        &self,
        host: Host,
        backend: Backend,
        complete: impl Fn(&Path) -> bool + Send + Sync,
    ) -> Result<()> {
        let (triple, variant): (&str, &str) = (host.into(), backend.into());
        let archive = format!("{triple}-{variant}.tar.gz");
        let digest = self.digest(&archive).with_context(|| {
            format!(
                "no pinned SHA-256 for {}/{} {archive}",
                self.repository, self.tag
            )
        })?;
        let url = format!(
            "https://github.com/{}/releases/download/{}/{archive}",
            self.repository, self.tag
        );
        let files = self.files;
        store::put(
            &self.version(),
            self.folder(host, backend),
            |folder| folder.is_dir() && complete(folder),
            move |stage| async move {
                extract(&url, &stage, files, Some(digest)).await?;
                Ok(stage)
            },
        )
        .await?;
        Ok(())
    }

    /// The pinned SHA-256 of the archive named `archive`, if it has one.
    fn digest(&self, archive: &str) -> Option<&'static str> {
        self.digests
            .iter()
            .find_map(|(name, digest)| (*name == archive).then_some(*digest))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_only_pinned_digests() {
        let release = Release {
            repository: "owner/repo",
            package: "package",
            tag: "v1",
            files: &[],
            digests: &[("archive.tar.gz", "abc")],
        };
        assert_eq!(release.digest("archive.tar.gz"), Some("abc"));
        assert_eq!(release.digest("other.tar.gz"), None);
    }
}
