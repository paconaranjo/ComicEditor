---
name: runtime
description: Sync ComicEditor's llama.cpp and stable-diffusion.cpp headers and Rust bindings. Use when updating native runtime releases, vendored C/C++ headers, koharu-llama, or koharu-diffusion after upstream API changes.
---

# Runtime

Run from the repository root:

```bash
.agents/skills/runtime/scripts/sync.sh
```

The script updates only the vendored C/C++ headers and prints the latest published llama.cpp and stable-diffusion.cpp versions.

Use those versions to update the `RELEASE` constants that identify the vendored headers:

- `crates/koharu-llama-sys/src/lib.rs`
- `crates/koharu-diffusion-sys/src/lib.rs`

Then review the generated bindings, update the safe wrappers in `koharu-llama` and `koharu-diffusion` as needed, and run focused Cargo checks for `koharu-llama-sys`, `koharu-diffusion-sys`, `koharu-llama`, `koharu-diffusion`, and `koharu-runtime`. State plainly if a native runtime was not tested on a real machine.
