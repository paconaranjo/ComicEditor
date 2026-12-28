//! libtorch and Koharu's C shim to it, built and released apart from
//! `koharu-rs/torch`.

use std::path::PathBuf;

use anyhow::Result;
use futures::future::BoxFuture;

use super::{Host, LIBRARIES, Package, Release, preload};
use crate::{Backend, Device};

pub(super) struct Torch;

/// libtorch at the release the shim was built against. It keeps the store
/// folder of the releases that shipped both, so a start removes them.
static LIBTORCH: Release = Release {
    repository: "koharu-rs/torch",
    package: "torch",
    tag: koharu_torch_sys::LIBTORCH,
    // Its libraries, and on AMD GPUs the kernels of AOTriton, libtorch's
    // fused attention there, which it reads from `aotriton.images` beside its
    // own library.
    files: &[
        "**/*.dll",
        "**/*.dylib",
        "**/*.so",
        "**/*.so.*",
        "**/aotriton.images/**",
    ],
    digests: &[
        (
            "aarch64-apple-darwin-metal.tar.gz",
            "3bde2e2f14a8d7a656cc5eb56074849b7d4f1b7103529aea985828e4f3754fd6",
        ),
        (
            "aarch64-unknown-linux-gnu-cuda.tar.gz",
            "9ec903f2489dc9714a05ebdea4d668ca46f859e7463a682300525031e2062d14",
        ),
        (
            "x86_64-pc-windows-msvc-cpu.tar.gz",
            "ca88e8e2e5008aca56d8059c634ed8694ee4285e2915d4abbb2941ca0424195c",
        ),
        (
            "x86_64-pc-windows-msvc-cuda.tar.gz",
            "0df3d0e537498e06b2aae53917ce7703c3211488af82e89001ec4f408b52376d",
        ),
        (
            "x86_64-pc-windows-msvc-hip.tar.gz",
            "3ec8e769c77c9ea30d62bd8fa61ddb743f295ad470798c14d151f83e4dffb866",
        ),
        (
            "x86_64-unknown-linux-gnu-cpu.tar.gz",
            "9708c185bf23cf441e1c1cb2ec84b1b7cc4592695336a0e33abbf216eed42bf1",
        ),
        (
            "x86_64-unknown-linux-gnu-cuda.tar.gz",
            "e29e2657d42c23643742855292d2d0730710b693e42718e8804d729e4cac9405",
        ),
        (
            "x86_64-unknown-linux-gnu-hip.tar.gz",
            "8c234a4e64fd8599ab4ce21e989d21dec471f40994109c4910db67d20b2901ab",
        ),
    ],
};

/// The shim at the release `koharu-torch-sys`'s headers come from.
static SHIM: Release = Release {
    repository: "koharu-rs/torch",
    package: "koharu-torch",
    tag: koharu_torch_sys::SHIM,
    files: LIBRARIES,
    digests: &[
        (
            "aarch64-apple-darwin-metal.tar.gz",
            "665ca883e4e1996ee1f43e118c50db9eaeb0d6c2fcf34d75981e165ae8843fe1",
        ),
        (
            "aarch64-unknown-linux-gnu-cuda.tar.gz",
            "4355eaae094927f115b44fdec805d0ecfc0097042e0ee9c56003049d1ecfeac8",
        ),
        (
            "x86_64-pc-windows-msvc-cpu.tar.gz",
            "167ad2e18fb9d340cc8d3467a073e2f9ba25d244f7c694b2e3cbb5de65734f22",
        ),
        (
            "x86_64-pc-windows-msvc-cuda.tar.gz",
            "efec5ae3a06ca6717fc75f59e63bac6e1552e903c0847d895b09987e4e2fa734",
        ),
        (
            "x86_64-pc-windows-msvc-hip.tar.gz",
            "bf80b6bf57b324c09c2e10e41e4c9bd1253b3ef62322ffd5bbb8331b8f9081ae",
        ),
        (
            "x86_64-unknown-linux-gnu-cpu.tar.gz",
            "d1934f439526ee4ea1bac6abdfe96a51128154ca58f873ad7bdb2e102e3f680d",
        ),
        (
            "x86_64-unknown-linux-gnu-cuda.tar.gz",
            "5e21864ee41becbd0b56a5f791f94b5708e77d643168aa87de6cdff937b66603",
        ),
        (
            "x86_64-unknown-linux-gnu-hip.tar.gz",
            "b2d3132778ae28a14fda11a727e494d74c1f320d952b540236e1d7f68fca5dca",
        ),
    ],
};

/// libtorch's own libraries for a GPU's `backend`, in load order, before the
/// shim. libtorch has no Vulkan build, so a Vulkan GPU's models run on its
/// CPU one. On macOS the root goes first, so dyld resolves libtorch's weak
/// C++ symbols inside one local image group instead of publishing them
/// globally.
fn libraries(backend: Backend) -> &'static [&'static str] {
    match backend {
        Backend::Cuda { .. } if cfg!(windows) => &[
            "c10.dll",
            "c10_cuda.dll",
            "caffe2_nvrtc.dll",
            "torch_global_deps.dll",
            "torch_cpu.dll",
            "torch_cuda.dll",
            "torch.dll",
        ],
        Backend::Cuda { .. } => &[
            "libc10.so",
            "libc10_cuda.so",
            "libcaffe2_nvrtc.so",
            "libtorch_global_deps.so",
            "libtorch_cpu.so",
            "libtorch_cuda.so",
            "libtorch.so",
        ],
        Backend::Rocm { .. } if cfg!(windows) => &[
            "c10.dll",
            "c10_hip.dll",
            "caffe2_nvrtc.dll",
            "torch_global_deps.dll",
            "torch_cpu.dll",
            "aotriton_v2.dll",
            "torch_hip.dll",
            "torch.dll",
        ],
        Backend::Rocm { .. } => &[
            "libc10.so",
            "libc10_hip.so",
            "libcaffe2_nvrtc.so",
            "libtorch_global_deps.so",
            "libtorch_cpu.so",
            "libaotriton_v2.so",
            "libtorch_hip.so",
            "libtorch.so",
        ],
        Backend::Metal => &[
            "libtorch.dylib",
            "libtorch_global_deps.dylib",
            "libtorch_cpu.dylib",
            "libc10.dylib",
        ],
        // Its OpenMP runtime first.
        Backend::Cpu | Backend::Vulkan if cfg!(windows) => &[
            "libiomp5md.dll",
            "c10.dll",
            "torch_global_deps.dll",
            "torch_cpu.dll",
            "torch.dll",
        ],
        Backend::Cpu | Backend::Vulkan => &[
            "libgomp.so.1",
            "libc10.so",
            "libtorch_global_deps.so",
            "libtorch_cpu.so",
            "libtorch.so",
        ],
    }
}

/// The archive libtorch comes in for `backend`.
fn variant(backend: Backend) -> Backend {
    match backend {
        Backend::Vulkan => Backend::Cpu,
        backend => backend,
    }
}

impl Package for Torch {
    /// Downloads libtorch and the shim.
    fn download(&self, host: Host, backend: Backend) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            let libraries = libraries(backend);
            LIBTORCH
                .download(host, variant(backend), move |folder| {
                    libraries
                        .iter()
                        .all(|library| folder.join(library).is_file())
                        // Without its kernels, AOTriton fails every fused
                        // attention as an invalid kernel image.
                        && (!matches!(backend, Backend::Rocm { .. })
                            || folder.join("aotriton.images").is_dir())
                })
                .await?;
            SHIM.download(host, variant(backend), |folder| {
                folder.join(shim_library()).is_file()
            })
            .await
        })
    }

    /// Loads libtorch from its folder, then the shim from its own. The shim
    /// finds libtorch's libraries already loaded, not beside it.
    fn load(&self, host: Host, gpu: &mut Device) -> Result<()> {
        let backend = gpu.backend;
        let libtorch = LIBTORCH.folder(host, variant(backend));
        let shim = SHIM.folder(host, variant(backend));
        for library in libraries(backend) {
            preload(&libtorch.join(library), false)?;
        }
        // libtorch's own C functions for the shim's tensors live in torch_cpu.
        koharu_torch_sys::load(&[
            &shim.join(shim_library()),
            &libtorch.join(libloading::library_filename("torch_cpu")),
        ])?;
        set_cudnn(backend)
    }

    fn versions(&self) -> Vec<PathBuf> {
        vec![LIBTORCH.version(), SHIM.version()]
    }
}

/// Sets libtorch's cuDNN switch once, before any model runs: on, but off for
/// ROCm on Windows, since the switch also turns MIOpen on and off and MIOpen
/// isn't reliable on Windows.
fn set_cudnn(backend: Backend) -> Result<()> {
    let cudnn = !(cfg!(windows) && matches!(backend, Backend::Rocm { .. }));
    let error = unsafe {
        koharu_torch_sys::aten_set_setting(koharu_torch_sys::ATEN_CUDNN_ENABLED, i64::from(cudnn))
    };
    anyhow::ensure!(error == 0, "libtorch has no cuDNN setting");
    Ok(())
}

fn shim_library() -> std::ffi::OsString {
    libloading::library_filename("koharu-torch")
}
