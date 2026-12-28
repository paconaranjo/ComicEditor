//! llama.cpp and stable-diffusion.cpp, the libraries Koharu runs on ggml,
//! and the devices ggml lists.

use std::{ffi::CStr, path::PathBuf};

use anyhow::Result;
use futures::future::BoxFuture;
use koharu_llama_sys::ggml_backend_dev_t;

use super::{Host, LIBRARIES, Package, Release};
use crate::{Backend, Device};

pub(super) struct Llama;

pub(super) struct Diffusion;

/// llama.cpp at the release `koharu-llama-sys`'s headers come from.
static LLAMA: Release = Release {
    repository: "koharu-rs/llama",
    package: "llama",
    tag: koharu_llama_sys::RELEASE,
    files: LIBRARIES,
    digests: &[
        (
            "aarch64-apple-darwin-metal.tar.gz",
            "e1474f14a247defd815b61404690246e3cd616ceacc1f999ef7816274c8b263b",
        ),
        (
            "aarch64-unknown-linux-gnu-cuda.tar.gz",
            "05f5fa8c9d0d6c64e99b71b3c9f1f3e4274a3056cad22724d4d81b387a408174",
        ),
        (
            "x86_64-pc-windows-msvc-cuda.tar.gz",
            "c4100911539e87422b8e573b41261098c702e0bea11558b5370ad699612d6bb8",
        ),
        (
            "x86_64-pc-windows-msvc-hip.tar.gz",
            "b10b011e68b0b6d426c798d91eb75e75169a6d90a769fcee646a87128922ba55",
        ),
        (
            "x86_64-pc-windows-msvc-vulkan.tar.gz",
            "27ceae1c1e6733a0d85d405f80ef46ffb865c9ed5c162d55134f3327d78223a3",
        ),
        (
            "x86_64-unknown-linux-gnu-cuda.tar.gz",
            "0f33e05bbd9f34edd76f946d6dcd445e65299243fb02e19f4206d9fa4de9b0e1",
        ),
        (
            "x86_64-unknown-linux-gnu-hip.tar.gz",
            "770e5706848610a83e7569031725e35ee5415d05b4ce1ddaf9d5eca04e8b4e68",
        ),
        (
            "x86_64-unknown-linux-gnu-vulkan.tar.gz",
            "9d3d5fb11a42a7b1005aec0d755d0e9e95e643dd56c440f2b0018bae99d8eaad",
        ),
    ],
};

/// stable-diffusion.cpp at the commit `koharu-diffusion-sys`'s header comes
/// from.
static DIFFUSION: Release = Release {
    repository: "koharu-rs/diffusion",
    package: "diffusion",
    tag: koharu_diffusion_sys::RELEASE,
    files: LIBRARIES,
    digests: &[
        (
            "aarch64-apple-darwin-metal.tar.gz",
            "6375d1c21d84054ed42cdb07a5287cc4d5c481e1e0c5d9f10b966a5b93713fea",
        ),
        (
            "aarch64-unknown-linux-gnu-cuda.tar.gz",
            "4145f9ab45585c31eba835a3221e2b38a547780b0e600a6ed1fa5850b5d37919",
        ),
        (
            "x86_64-pc-windows-msvc-cuda.tar.gz",
            "1e14b413a94a4ff7f47014ef3b4d9b11682eac8b672424c85baa3df8536a6da8",
        ),
        (
            "x86_64-pc-windows-msvc-hip.tar.gz",
            "f2a086b876717b81765dfe48721eb73fe284d96492c51eb69029424d96d2aff8",
        ),
        (
            "x86_64-pc-windows-msvc-vulkan.tar.gz",
            "cfb8f732d67b47255943db2138da64ac4a6b205a31e537a332595d723dc026c2",
        ),
        (
            "x86_64-unknown-linux-gnu-cuda.tar.gz",
            "59e405410a6de538f293db3dee199c034b39427434f8a7974a1c51478b78af38",
        ),
        (
            "x86_64-unknown-linux-gnu-hip.tar.gz",
            "2c3db3d4db88986e4c495c910e028e59a7c2e53206447fad946195813ef8ef34",
        ),
        (
            "x86_64-unknown-linux-gnu-vulkan.tar.gz",
            "31f3ddd046aa592e155f68345ac2627db9290d18b1141bdb2ecf78a2c5dae4a8",
        ),
    ],
};

impl Package for Llama {
    fn download(&self, host: Host, backend: Backend) -> BoxFuture<'_, Result<()>> {
        Box::pin(LLAMA.download(host, backend, |_| true))
    }

    fn load(&self, host: Host, gpu: &mut Device) -> Result<()> {
        let folder = LLAMA.folder(host, gpu.backend);
        let llama = folder.join(libloading::library_filename("llama"));
        let mtmd = folder.join(libloading::library_filename("mtmd"));
        let common = folder.join(libloading::library_filename("llama-common"));
        koharu_llama_sys::load(&[&llama, &mtmd, &common])?;
        listed(gpu)
    }

    fn versions(&self) -> Vec<PathBuf> {
        vec![LLAMA.version()]
    }
}

impl Package for Diffusion {
    fn download(&self, host: Host, backend: Backend) -> BoxFuture<'_, Result<()>> {
        Box::pin(DIFFUSION.download(host, backend, |_| true))
    }

    fn load(&self, host: Host, gpu: &mut Device) -> Result<()> {
        let library = DIFFUSION
            .folder(host, gpu.backend)
            .join(libloading::library_filename("stable-diffusion"));
        koharu_diffusion_sys::load(&[&library])?;
        Ok(())
    }

    fn versions(&self) -> Vec<PathBuf> {
        vec![DIFFUSION.version()]
    }
}

/// Gives `gpu` llama.cpp's description, once llama.cpp lists it at its index
/// under its name: a GPU is one llama.cpp found, at the index libtorch
/// addresses it by, so a Vulkan loader on disk without a Vulkan device
/// doesn't count.
fn listed(gpu: &mut Device) -> Result<()> {
    let listed = unsafe {
        (gpu.index < koharu_llama_sys::ggml_backend_dev_count())
            .then(|| describe(koharu_llama_sys::ggml_backend_dev_get(gpu.index)))
    };
    match listed {
        Some((name, description)) if name == gpu.name => {
            gpu.description = description;
            Ok(())
        }
        _ => anyhow::bail!("llama.cpp doesn't list {} at {}", gpu.name, gpu.index),
    }
}

/// A listed device's name and description.
unsafe fn describe(device: ggml_backend_dev_t) -> (String, String) {
    let text = |text| {
        unsafe { CStr::from_ptr(text) }
            .to_string_lossy()
            .into_owned()
    };
    unsafe {
        (
            text(koharu_llama_sys::ggml_backend_dev_name(device)),
            text(koharu_llama_sys::ggml_backend_dev_description(device)),
        )
    }
}
