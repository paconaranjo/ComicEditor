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
};
use serde::{Deserialize, Serialize};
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
        // Ask paths-info directly: hf-hub drops the LFS SHA-256 it
        // names `oid`, and its file metadata follows the resolve
        // redirect to the CDN, where `X-Repo-Commit` is gone. The
        // pinned commit is in this URL, so the hashes it returns are
        // the ones that commit names.
        let endpoint = std::env::var("HF_ENDPOINT")
            .unwrap_or_else(|_| "https://huggingface.co".to_owned());
        let url = format!(
            "{}/api/{}/{}/paths-info/{}",
            endpoint.trim_end_matches('/'),
            self.kind.plural(),
            self.id,
            self.commit
        );
        let entries = (|| async {
            let mut request = transfer::client()
                .await?
                .post(&url)
                .json(&PathsInfoRequest { paths: [name] });
            if let Ok(token) = std::env::var("HF_TOKEN")
                && !token.is_empty()
            {
                request = request.bearer_auth(token);
            }
            Ok::<_, anyhow::Error>(
                request
                    .send()
                    .await?
                    .error_for_status()?
                    .json::<Vec<PathInfo>>()
                    .await?,
            )
        })
        .retry(BACKOFF)
        .when(|error| {
            error
                .downcast_ref::<reqwest::Error>()
                .is_some_and(|error| error.is_connect() || error.is_timeout())
        })
        .notify(|error, delay| {
            tracing::warn!(?delay, "retrying asking the Hub what {name} is: {error:#}")
        })
        .await
        .with_context(|| format!("couldn't ask the Hub what {name} is at {}", self.commit))?;
        let entry = entries
            .into_iter()
            .find(|entry| entry.kind == "file" && entry.path == name)
            .with_context(|| format!("{name} is not in {} at {}", self.id, self.commit))?;
        checked(entry)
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

/// The paths-info request for one file.
#[derive(Serialize)]
struct PathsInfoRequest<'a> {
    paths: [&'a str; 1],
}

/// One paths-info entry, as the Hub writes it.
#[derive(Deserialize)]
struct PathInfo {
    #[serde(rename = "type")]
    kind: String,
    oid: String,
    size: u64,
    path: String,
    lfs: Option<LfsInfo>,
}

/// An LFS file's paths-info record: `oid` is its SHA-256.
#[derive(Deserialize)]
struct LfsInfo {
    oid: String,
    size: Option<u64>,
}

/// What a paths-info entry says a file is, once its hash is the
/// shape the pinned commit's file must have.
fn checked(entry: PathInfo) -> Result<Expected> {
    match entry.lfs {
        Some(lfs) => {
            ensure!(
                is_sha256(&lfs.oid),
                "the Hub gave no SHA-256 for an LFS file"
            );
            ensure!(
                lfs.size.is_none_or(|size| size == entry.size),
                "the Hub gave two sizes for an LFS file"
            );
            Ok(Expected {
                size: entry.size,
                hash: Hash::Sha256(lfs.oid.to_ascii_lowercase()),
            })
        }
        // A file in git itself is named by its blob id, the SHA-1
        // of its git framing.
        None => {
            ensure!(
                entry.oid.len() == 40
                    && entry.oid.bytes().all(|byte| byte.is_ascii_hexdigit()),
                "the Hub gave no git blob id for a file"
            );
            Ok(Expected {
                size: entry.size,
                hash: Hash::GitBlob(entry.oid.to_ascii_lowercase()),
            })
        }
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

    #[test]
    fn paths_info_lfs_oid_is_the_sha256() {
        let entry = PathInfo {
            kind: "file".to_owned(),
            oid: "657a0f08fc1e1b9807b5b493e4e79e3b9a537994".to_owned(),
            size: 155_853_620,
            path: "onnx/model.onnx".to_owned(),
            lfs: Some(LfsInfo {
                oid: "21ac8daa8e7873ae7a11e136c2092f276f2f4a247cea99528bd0cd616a42ec1a"
                    .to_owned(),
                size: Some(155_853_620),
            }),
        };
        let expected = checked(entry).unwrap();
        assert_eq!(expected.size, 155_853_620);
        assert!(matches!(
            expected.hash,
            Hash::Sha256(hash)
                if hash == "21ac8daa8e7873ae7a11e136c2092f276f2f4a247cea99528bd0cd616a42ec1a"
        ));

        let xet_hash = PathInfo {
            kind: "file".to_owned(),
            oid: "657a0f08fc1e1b9807b5b493e4e79e3b9a537994".to_owned(),
            size: 7,
            path: "weights.bin".to_owned(),
            lfs: Some(LfsInfo {
                oid: "not-a-sha256".to_owned(),
                size: Some(7),
            }),
        };
        assert!(checked(xet_hash).is_err());
    }
}
