use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use backon::Retryable;
use hf_hub::{
    HFClient, HFError, RepoType, RepoTypeAny,
    progress::{DownloadEvent, ProgressEvent, ProgressHandler},
    repository::RepoTreeEntry,
};
use sha1::Digest as _;
use sha2::Digest as _;
use tokio::sync::OnceCell;

use crate::{
    store,
    transfer::{self, Activity, BACKOFF, USER_AGENT},
};

/// A Hugging Face model or dataset at a pinned commit.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct Repository {
    kind: RepoTypeAny,
    id: &'static str,
    commit: &'static str,
}

impl Repository {
    #[must_use]
    pub const fn model(id: &'static str, commit: &'static str) -> Self {
        Self::pinned(RepoTypeAny::Model, id, commit)
    }

    #[must_use]
    pub const fn dataset(id: &'static str, commit: &'static str) -> Self {
        Self::pinned(RepoTypeAny::Dataset, id, commit)
    }

    /// A repository is pinned only by a full commit hash, which a constant
    /// checks as it builds.
    const fn pinned(kind: RepoTypeAny, id: &'static str, commit: &'static str) -> Self {
        let hash = commit.as_bytes();
        assert!(hash.len() == 40, "a commit hash has 40 digits");
        let mut index = 0;
        while index < hash.len() {
            assert!(
                hash[index].is_ascii_hexdigit(),
                "a commit hash is hexadecimal"
            );
            index += 1;
        }
        Self { kind, id, commit }
    }

    /// The paths of the files `names` names, in the same order, each fetched
    /// first if the store doesn't have it; files transfer one after another.
    #[tracing::instrument(skip_all, fields(repository = self.id))]
    pub async fn resolve<const N: usize>(&self, names: [&str; N]) -> Result<[PathBuf; N]> {
        let paths = names.map(|name| self.path(name));
        for (name, path) in names.iter().zip(&paths) {
            store::put(
                path,
                path.clone(),
                |path| path.is_file(),
                |folder| self.fetch(name, folder),
            )
            .await?;
        }
        Ok(paths)
    }

    /// Whether the store has the file `name`, without going over the network.
    #[must_use]
    pub fn exists(&self, name: &str) -> bool {
        self.path(name).is_file()
    }

    /// Fetches `name` into `folder` through the Hub's client and returns where
    /// it put it, once the file matches the pinned commit's own hashes. The
    /// client's local-folder download follows the Hub's redirect before it
    /// reads the Xet hash on it, so it never takes Xet's chunks: the file
    /// comes as one plain stream, which starts over when it breaks off.
    async fn fetch(&self, name: &str, folder: PathBuf) -> Result<PathBuf> {
        let expected = self.expected(name).await?;
        if let Some(limit) = koharu_config::ModelsConfig::configured_limit_bytes() {
            ensure!(
                expected.size <= limit,
                "download is {:.1} GB, over the {:.1} GB limit in Options → Models; raise the limit to download it",
                expected.size as f64 / 1e9,
                limit as f64 / 1e9
            );
        }
        let (owner, repository) = hf_hub::split_id(self.id);
        let activity = Arc::new(Activity::start(name.rsplit('/').next().unwrap_or(name)));
        let fetched = (|| async {
            Ok(client()
                .await?
                .repository(self.kind, owner, repository)
                .download_file()
                .filename(name)
                .revision(self.commit)
                .local_dir(folder.clone())
                .progress(Arc::clone(&activity))
                .send()
                .await?)
        })
        .retry(BACKOFF)
        .when(broke_off)
        .notify(|error, delay| tracing::warn!(?delay, "retrying {name}: {error:#}"))
        .await;
        // A file that doesn't match the pinned commit never reaches the
        // store: it is still in the staging folder, which the store drops.
        let verified = async {
            let path = fetched?;
            let checked = path.clone();
            tokio::task::spawn_blocking(move || verify(&checked, &expected)).await??;
            Ok(path)
        }
        .await;
        activity.finish(verified)
    }

    /// What the pinned commit says `name` is: its size, and the hash its
    /// content has there. The commit hash pins the tree these come from, so
    /// a download matching them is the file the pin names, whoever served
    /// the bytes.
    async fn expected(&self, name: &str) -> Result<Expected> {
        let (owner, repository) = hf_hub::split_id(self.id);
        let repository = client().await?.repository(self.kind, owner, repository);
        let entries = repository
            .get_paths_info()
            .paths(vec![name.to_owned()])
            .revision(self.commit)
            .send()
            .await
            .with_context(|| format!("couldn't ask the Hub what {name} is at {}", self.commit))?;
        let (oid, size, lfs) = entries
            .into_iter()
            .find_map(|entry| match entry {
                RepoTreeEntry::File {
                    oid,
                    size,
                    path,
                    lfs,
                    ..
                } if path == name => Some((oid, size, lfs)),
                _ => None,
            })
            .with_context(|| format!("{name} is not in {} at {}", self.id, self.commit))?;
        match lfs {
            // An LFS file's content hash is its SHA-256. paths-info names
            // it `oid`, which hf-hub does not read into `sha256`, so it
            // arrives empty; the resolve HEAD's ETag is that same SHA-256.
            Some(lfs) => {
                let sha256 = match lfs.sha256 {
                    Some(sha256) => sha256,
                    None => {
                        let metadata = repository
                            .get_file_metadata()
                            .filepath(name.to_owned())
                            .revision(self.commit)
                            .send()
                            .await
                            .with_context(|| {
                                format!("couldn't ask the Hub what {name} is at {}", self.commit)
                            })?;
                        ensure!(
                            metadata.commit_hash == self.commit,
                            "the Hub resolved {name} at {}, not {}",
                            metadata.commit_hash,
                            self.commit
                        );
                        ensure!(
                            is_sha256(&metadata.etag),
                            "the Hub gave no SHA-256 for an LFS file"
                        );
                        metadata.etag.to_ascii_lowercase()
                    }
                };
                Ok(Expected {
                    size: lfs.size.unwrap_or(size),
                    hash: Hash::Sha256(sha256),
                })
            }
            // A file in git itself is named by its blob id, the SHA-1
            // of its git framing.
            None => Ok(Expected {
                size,
                hash: Hash::GitBlob(oid),
            }),
        }
    }

    fn path(&self, name: &str) -> PathBuf {
        store::root()
            .join("huggingface")
            .join(self.kind.plural())
            .join(self.id.replace(['/', '\\'], "--"))
            .join("snapshots")
            .join(self.commit)
            .join(name)
    }
}

/// What a file of a pinned commit is: its size, and the hash of its content
/// there.
struct Expected {
    size: u64,
    hash: Hash,
}

enum Hash {
    /// An LFS file's SHA-256.
    Sha256(String),
    /// A git file's blob id.
    GitBlob(String),
}

/// Whether the file at `path` is the one `expected` names, by size and hash.
fn verify(path: &Path, expected: &Expected) -> Result<()> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    ensure!(
        size == expected.size,
        "{} is {size} bytes, not the {} the pinned commit names",
        path.display(),
        expected.size
    );
    let (kind, wanted, actual) = match &expected.hash {
        Hash::Sha256(wanted) => {
            let mut hasher = sha2::Sha256::new();
            copy(&mut file, |chunk| hasher.update(chunk))?;
            ("sha256", wanted, format!("{:x}", hasher.finalize()))
        }
        Hash::GitBlob(wanted) => {
            let mut hasher = sha1::Sha1::new();
            hasher.update(format!("blob {size}\0"));
            copy(&mut file, |chunk| hasher.update(chunk))?;
            ("git blob", wanted, hex(&hasher.finalize()))
        }
    };
    ensure!(
        &actual == wanted,
        "{} has {kind} {actual}, not the {wanted} the pinned commit names",
        path.display()
    );
    Ok(())
}

/// Whether `text` is a SHA-256 written in hexadecimal.
fn is_sha256(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Lowercase hexadecimal, as the Hub writes its hashes.
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Feeds `file` to `sink` a chunk at a time.
fn copy(file: &mut File, mut sink: impl FnMut(&[u8])) -> Result<()> {
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            return Ok(());
        }
        sink(&buffer[..read]);
    }
}

/// Whether a file broke off on its way: the client retries the request for a
/// file, but not what comes of it.
fn broke_off(error: &anyhow::Error) -> bool {
    matches!(
        error.downcast_ref(),
        Some(HFError::Request { source, .. }) if source.is_decode()
    )
}

/// The Hub's client, over the transfers' own. Files go to the store, not the
/// Hub's own cache.
async fn client() -> Result<&'static HFClient> {
    static CLIENT: OnceCell<HFClient> = OnceCell::const_new();
    CLIENT
        .get_or_try_init(|| async {
            HFClient::builder()
                .client(transfer::client().await?.clone())
                // The client sends it already; the Hub's own client for
                // redirects takes it from here.
                .user_agent(USER_AGENT)
                .cache_enabled(false)
                // It waits half a second before it asks again, then one, and so
                // on to eight, each cut short at random.
                .retry_base_delay(Duration::from_millis(250))
                .build()
                .context("couldn't build the Hugging Face client")
        })
        .await
}

impl ProgressHandler for Activity {
    fn on_progress(&self, event: &ProgressEvent) {
        let ProgressEvent::Download(event) = event else {
            return;
        };
        match event {
            DownloadEvent::Start { total_bytes, .. } => self.progress(0, *total_bytes),
            DownloadEvent::Progress { files } => {
                for file in files {
                    self.progress(file.bytes_completed, file.total_bytes);
                }
            }
            DownloadEvent::AggregateProgress {
                bytes_completed,
                total_bytes,
                ..
            } => self.progress(*bytes_completed, *total_bytes),
            DownloadEvent::Complete => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn staged(content: &[u8]) -> (tempfile::TempDir, PathBuf) {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("weights.bin");
        std::fs::write(&path, content).unwrap();
        (folder, path)
    }

    #[test]
    fn an_lfs_file_matches_its_sha256_and_size() {
        let (_folder, path) = staged(b"weights");
        let expected = Expected {
            size: 7,
            hash: Hash::Sha256(format!("{:x}", sha2::Sha256::digest(b"weights"))),
        };
        verify(&path, &expected).unwrap();

        let wrong_hash = Expected {
            size: 7,
            hash: Hash::Sha256(format!("{:x}", sha2::Sha256::digest(b"other"))),
        };
        assert!(verify(&path, &wrong_hash).is_err());

        let wrong_size = Expected {
            size: 8,
            hash: expected.hash,
        };
        assert!(verify(&path, &wrong_size).is_err());
    }

    #[test]
    fn a_git_file_matches_its_blob_id() {
        let (_folder, path) = staged(b"config");
        // `git hash-object` of "config" without a trailing newline.
        let expected = Expected {
            size: 6,
            hash: Hash::GitBlob("30fa1ceaf36334498cbd5a1e976cd4e7a7b63cc2".to_owned()),
        };
        verify(&path, &expected).unwrap();

        let wrong = Expected {
            size: 6,
            hash: Hash::GitBlob("0".repeat(40)),
        };
        assert!(verify(&path, &wrong).is_err());
    }

    #[test]
    fn only_a_full_hexadecimal_hash_is_a_sha256() {
        assert!(is_sha256(&"a".repeat(64)));
        assert!(!is_sha256(&"a".repeat(40)));
        assert!(!is_sha256(&"g".repeat(64)));
    }
}
