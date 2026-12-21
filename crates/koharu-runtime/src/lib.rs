//! Gets Koharu ready to run models on this machine's GPU.

mod awake;
mod device;
mod hardware;
mod huggingface;
mod packages;
mod release;
mod store;
mod transfer;
mod turn;

use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use anyhow::Context;
use tokio::sync::OnceCell;

pub use awake::{Awake, keep_awake};
pub use device::{Backend, Device, Memory};
pub use hardware::{Gpu, Reason, Status};
pub use huggingface::Repository;
pub use release::ReleaseArchive;
pub use store::{InstalledModel, list_installed, uninstall as uninstall_model};
pub use transfer::{State, Transfer, transfers};
pub use turn::{Library, Turn};

/// Koharu's root: the folder setup put it in, in Windows release builds, where
/// this user can write it, which a per-machine install's, under Program Files,
/// isn't. The store goes in it, and the app's projects beside the store.
pub fn root() -> Option<&'static Path> {
    static ROOT: LazyLock<Option<PathBuf>> = LazyLock::new(|| {
        if !cfg!(all(windows, not(debug_assertions))) {
            return None;
        }
        let executable = std::env::current_exe().expect("Koharu knows where its executable is");
        let folder = executable.parent().expect("an executable is in a folder");
        match tempfile::tempfile_in(folder) {
            Err(error) if error.kind() == ErrorKind::PermissionDenied => None,
            _ => Some(folder.to_owned()),
        }
    });
    ROOT.as_deref()
}

static DEVICE: OnceCell<Device> = OnceCell::const_new();

/// Whether a start is under way, so `hardware` can answer at once instead of
/// waiting for the downloads and loads a start can take.
static STARTING: AtomicBool = AtomicBool::new(false);

/// Why the last start failed and when, so `hardware` can show it without
/// starting again on every look; a look a minute later tries again.
static LAST_FAILURE: Mutex<Option<(String, Instant)>> = Mutex::new(None);

/// Where every model runs: the best GPU, once what it needs is downloaded and
/// loaded. Every caller shares that start, and a failed one is tried again on
/// the next call.
pub async fn device() -> anyhow::Result<&'static Device> {
    DEVICE
        .get_or_try_init(|| async {
            STARTING.store(true, Ordering::SeqCst);
            let result = async {
                let gpu = hardware::best().context("GPU is not available")?;
                let device = packages::start(&gpu.device)
                    .await
                    .with_context(|| format!("{} can't be used", gpu.device.description))?;
                tracing::info!("models run on {}", device.description);
                Ok(device)
            }
            .await;
            if let Err(error) = &result {
                *LAST_FAILURE.lock().expect("the failure lock") =
                    Some((format!("{error:#}"), Instant::now()));
            }
            STARTING.store(false, Ordering::SeqCst);
            result
        })
        .await
}

/// Every GPU the probes found, best first, answered at once: the best running
/// once the runtime started on it, failed with why when its last start failed,
/// and usable while a start is still under way, which this look starts when
/// none is and the last failure is a minute old. The rest follow, usable or
/// not.
pub async fn hardware() -> Vec<Gpu> {
    let mut gpus = hardware::gpus().to_vec();
    // The runtime starts on the first, `hardware::best`.
    if let Some(best) = gpus.first_mut().filter(|gpu| gpu.status == Status::Usable) {
        if let Some(device) = DEVICE.get() {
            best.device = device.clone();
            best.status = Status::Running {
                memory: device.memory(),
            };
        } else if !STARTING.load(Ordering::SeqCst) {
            let failure = LAST_FAILURE.lock().expect("the failure lock").clone();
            match failure {
                Some((error, at)) if at.elapsed() < Duration::from_secs(60) => {
                    best.status = Status::Failed { error };
                }
                _ => {
                    // Claim the start so the next look doesn't start another;
                    // `device` clears it when the start ends.
                    if !STARTING.swap(true, Ordering::SeqCst) {
                        tokio::spawn(async {
                            let _ = device().await;
                        });
                    }
                }
            }
        }
    }
    gpus
}
