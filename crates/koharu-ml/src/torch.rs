//! libtorch on the runtime's device: the device as libtorch sees it, the
//! precision models run in there, and its turns on it.

use koharu_runtime::{Backend, Device, Library, Turn};
use koharu_torch::Kind;

/// `device` as a libtorch device, and the precision its models run in: BF16
/// where the device computes in it, F32 elsewhere.
pub(crate) fn device(device: &Device) -> (koharu_torch::Device, Kind) {
    let precision = |bfloat16| {
        if bfloat16 {
            Kind::BFloat16
        } else {
            Kind::Float
        }
    };
    match device.backend {
        // libtorch has no Vulkan build, so the runtime installs its CPU one.
        Backend::Cpu | Backend::Vulkan => (koharu_torch::Device::Cpu, Kind::Float),
        // libtorch addresses HIP devices as CUDA ones.
        Backend::Cuda { compute_capability } => (
            koharu_torch::Device::Cuda(device.index),
            precision(compute_capability >= 80),
        ),
        Backend::Rocm { target } => (
            koharu_torch::Device::Cuda(device.index),
            precision(
                matches!(target, "gfx908" | "gfx90a" | "gfx942" | "gfx950")
                    || target.starts_with("gfx11")
                    || target.starts_with("gfx12"),
            ),
        ),
        Backend::Metal => (koharu_torch::Device::Mps, Kind::Float),
    }
}

/// The provider name Actividad and the log show for `device`: what the
/// model actually computes on, which for a Vulkan GPU is the CPU, since
/// libtorch has no Vulkan build. Saying so keeps a two-minute CPU
/// detection on an integrated GPU from reading as a hang on the GPU.
pub(crate) fn provider(device: &Device) -> &'static str {
    match device.backend {
        Backend::Cpu => "CPU \u{b7} LibTorch F32",
        Backend::Vulkan => "CPU \u{b7} LibTorch F32 (sin Vulkan)",
        Backend::Cuda { compute_capability } if compute_capability >= 80 => {
            "CUDA \u{b7} LibTorch BF16"
        }
        Backend::Cuda { .. } => "CUDA \u{b7} LibTorch F32",
        Backend::Rocm { target }
            if matches!(target, "gfx908" | "gfx90a" | "gfx942" | "gfx950")
                || target.starts_with("gfx11")
                || target.starts_with("gfx12") =>
        {
            "ROCm \u{b7} LibTorch BF16"
        }
        Backend::Rocm { .. } => "ROCm \u{b7} LibTorch F32",
        Backend::Metal => "Metal \u{b7} LibTorch F32",
    }
}

/// What `f` computes without gradients, in libtorch's turn on the device.
pub(crate) fn inference<T>(f: impl FnOnce() -> T) -> T {
    let _turn = Turn::take(Library::Torch);
    koharu_torch::inference_mode(f)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(backend: Backend) -> Device {
        Device {
            name: "Vulkan0".to_owned(),
            index: 0,
            description: "Intel(R) UHD Graphics 620".to_owned(),
            backend,
            integrated: true,
        }
    }

    /// The laptop case: a Vulkan integrated GPU still runs LibTorch
    /// models on the CPU, and the label must say so.
    #[test]
    fn a_vulkan_device_reports_the_cpu_it_really_runs_on() {
        assert_eq!(
            provider(&device(Backend::Vulkan)),
            "CPU \u{b7} LibTorch F32 (sin Vulkan)"
        );
        assert_eq!(provider(&device(Backend::Cpu)), "CPU \u{b7} LibTorch F32");
    }
}
