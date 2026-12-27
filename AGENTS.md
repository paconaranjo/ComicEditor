# Working on ComicEditor

ComicEditor is a local-first manga **and comics** translator and editor: a Rust workspace with a TypeScript interface, shipped as a desktop app. It is a fork of [Koharu](https://github.com/koharu-rs/koharu); keep the attribution and the MIT OR Apache-2.0 license intact. Internal crates, packages, and identifiers still carry the `koharu` name — that is deliberate, do not rename them. User-facing identity is ComicEditor: product name, window title, installer, data folders (`%LOCALAPPDATA%\ComicEditor`, `~/.comiceditor`), and the feedback/issue links point at this repository, never at upstream's updater, Discord, or Sentry project.

This file holds durable decision rules only. Architecture, file layouts, crate and helper names, model inventories, and anything else a refactor can change belong in crate READMEs and the docs. Normal Rust, TypeScript, testing, formatting, and Git practices are assumed.

## Product

- Models run on the user's machine. Pages and text leave it only through a hosted provider the user chose; a cloud OCR or translator sends only the text or block crop it needs, never the whole project by default.
- The gallery puts the user's own pages first, then western comics and catalogs, and the built-in manga and manhwa sites last. A page the user adds is read only when they ask, interpreted from its own markup for volumes and covers, and opened on its site; it is never added to the built-in catalog, and no download or DRM bypass is built for it.
- Western comics are first-class, not a manga afterthought: left-to-right reading order, western OCR recognizers, and Spanish typography (¡ ¿) are supported paths, and a change that breaks them is a regression.
- Editor behavior that is not already specified matches Photoshop or Clip Studio Paint. Ordinary editing happens in the app, not through an export and re-import round trip. PSD export keeps text editable with simple numbering: panels and texts are numbered separately, balloons are not numbered, and PSD folders carry the block type (for example `#3 · Globo` and `#5 · Cartela`), matching the Script panel, Layers panel, and canvas. Do not reintroduce hierarchical numbers such as `2.1.1`.
- The Photoshop UXP panel (`photoshop-uxp/`, narrow dockable panel) talks to a local bridge on 127.0.0.1 only, paired with the six-digit code in Options → Photoshop and a session token; nothing goes to the cloud. Pages and blocks match by their stable ids, never by the derived visible number, so reordering renumbers without breaking the link. Style profiles (Globos/Narración/Robot…) are defined in ComicEditor and only applied from Photoshop, never edited into a second copy there. Sync categories default on for texts/state, position/size/order, styles/profiles, clean-up (its layer only) and new/deleted blocks (deletions confirmed); background/restored is off by default, manual only and never automatic, and conflicts always stop for a per-block choice. Phase 1 lists pages and opens the editable PSD; phase 2 brings ComicEditor's text, style, and position changes into that PSD by stable id; phase 3 sends Photoshop's text and review marks, style, and position back against the last synced snapshot, stopping per block on a conflict and never overwriting a locked block. Do not claim clean-up/background pixels, new/deleted blocks, or sync-on-save works until its phase lands and is tested in Photoshop.
- Desktop API keys and sign-in tokens are stored encrypted, with the key kept in the OS credential store. Do not fall back to a project environment file, and never log a key.

## Commands

- `bun install` once; `bun dev` for development (terminal stays open), `bun run build` for the release executable and installers, `bun run build -- --no-bundle` for the executable alone.
- Windows builds need NASM and LLVM (`clang-cl`) on `PATH`; verify with `nasm -v` and `clang-cl --version` before blaming the code. The app is 64-bit only. In PowerShell, if the installers did not update `PATH`, prepend the session path first, for example `$env:Path = "C:\Program Files\LLVM\bin;$env:LOCALAPPDATA\bin\NASM;C:\Program Files\NASM;" + $env:Path`. Use `bun x ...`, not `bunx`, in PowerShell instructions.
- `bun run fetch:ort` fetches the ONNX Runtime DLLs the build and the portable package need; it runs automatically before dev/build on Windows.
- Checks: `cargo fmt`, `cargo clippy -- -D warnings`, `cargo test --workspace --tests`, `bun run lint`, `bun run typecheck`, `bun run test`, `bun run check`. Run the smallest relevant one first (see Verification).

## Changes

- Never add backward compatibility, except that a project file a release wrote keeps opening. When an API, schema, file format, configuration, or ownership boundary changes, delete the replaced form: no alias, forwarding layer, compatibility parser, upgrade decoder, stub, or disabled flag.
- Changing a released project format ships an upgrade to the new one, which leaves the file as it was if it fails. A format no release wrote gets no upgrade.
- Prefer a coherent ownership redesign over cosmetic renaming. Defaults and provider-specific behavior belong to the component that owns them, not to a central list of special cases.
- Work in small, separate pull requests that respect the current structure. Do not group unrelated changes to reduce review steps.
- Make the smallest change that solves the problem. Leave unrelated configuration, documentation, generated files, and workflows alone. A feature does not land beside drive-by cleanup.
- When two changes implement the same workflow, keep one and extend the existing command or configuration.
- If the code you are changing has moved, rebase onto its new owner. Do not port a patch onto a deleted tree.
- Invalid configuration and model output fail closed. A project file fails to open only when it doesn't parse, isn't this app's format or version, or would crash a reader; its structure is kept by the operations that write it, not checked again. Do not add a repair or defaulting layer that can change meaning.
- Dependency patches are inventoried in [docs/parches-dependencias.md](docs/parches-dependencias.md): every Git fork and prerelease or exact pin in `Cargo.toml`/`package.json` files belongs there, with its reason or "por confirmar". Update that matrix in the same change that adds, moves, or removes one.
- Upstream Koharu patches are cherry-picked, never merged wholesale: check each one against the fork's changes, keep ComicEditor behavior where they conflict, and never apply one without the maintainer's go-ahead.

## Code

- Write the smallest code that does the job. Inline a helper with one caller, keep a small module in its parent, and do not wrap a type without adding a responsibility.
- Reach for a crate before writing code: a well-known external crate first, then one in this repository. Hand-write only what no crate covers, and prefer a cross-platform crate to per-platform branches.
- Keep safe public APIs apart from unsafe FFI, dynamic loading, and build integration.
- Do not hand-edit generated or derived source. Change its input and rerun the generator. (`protocol.ts` is generated from the Rust IPC definitions; if you must edit it by hand to land a change, say so in the PR.)
- Comments explain ownership, invariants, upstream mapping, or a deliberate divergence. Do not narrate straightforward code.
- Do not commit credentials, model weights, datasets, generated outputs, or machine-specific files.
- Search with `rg`, never `grep`.

## Interface

- User-visible strings go through the translation function and the locale files. Spanish is the minimum for new text; add every new key to all 13 locales with the same schema (Spanish and English translated, untranslated locales in English until translated). A missing key fails CI, and hardcoded English in a translated surface is incomplete.
- An interface language's display name is that language's own name in every locale.
- The translation-target language list stays in the active UI language. Drop a country name unless the entry is a real variant.
- Do not show status the current selection already implies. Do not add a second job kind, cancel path, or counter for an operation an existing command covers.
- Use the existing control library for standard interaction. Commit on selection or an uncanceled drop, never on focus or hover. Ignore a canceled drag. A shortcut never steals keys from a focused control.
- Test native widgets and downloads in the desktop shell, not browser assumptions: CEF does not deliver blob downloads, and native selects need `color-scheme` to follow the dark theme. File export goes through the native save dialog.
- Show how new UI will look before implementing it: description first, then a mockup, then the requested changes, then code. Keep the mockup updated with the implementation, and make unchanged elements match the real interface exactly. Simplicity and instant opening beat clever automation.

## Models

- A port stays structurally traceable to a commit-pinned upstream implementation. Preserve checkpoint-affecting names, construction order, parameter paths, tensor layouts, execution order, and postprocessing semantics. Explain each intentional divergence next to the affected code.
- Missing or unexpected weights mean an architecture or parameter-name mismatch. Fix that before changing the loader.
- Every model has the same public lifecycle, with model-specific inputs and outputs. Network and weight loading stay apart from preprocessing, postprocessing, slicing, and result types. Do not add pass-through types or layers.
- Accept a device at the model boundary and convert it once. Create token IDs and index tensors on the model device; a CPU tensor used against accelerator embeddings is a defect.
- Use the established loading paths unless they are proven insufficient.
- Disable gradient tracking during inference.
- Models download on first use from a pinned revision and are verified by SHA-256 before use. Never bundle weights into the repository or the installer.
- Every model carries its own license, separate from the app's: label academic or non-commercial weights (for example CC BY-NC) in the selector before download, keep attribution in the README, and do not add a model whose license you have not checked. Such models are optional downloads only and are never packaged or made the default. The same goes for fonts and other third-party assets.

## Performance

- Optimize and benchmark on the actual target device with representative inputs. Load assets and warm models outside the measured region, and account for asynchronous accelerator execution.
- Remove redundant transfers, synchronization, allocations, and per-pixel host loops before adding concurrency or caching.
- Report the device, input size, baseline, result, and correctness difference.

## Verification

- Run the smallest relevant check or focused test once, in the debug profile. Run full suites, other profiles, or end-to-end tests only when asked.
- Add a test only where it protects a real regression boundary. Do not lock a translated phrase, a language display name, a registration string, or a one-line behavior the owner can read. Do not add a second harness for behavior existing tests cover, a test of a compatibility shim, or a benchmark nobody asked for.
- A model port needs a structured comparison with upstream on identical inputs: shapes, ranges, boxes, scores, masks, and ordering. A green build is not that comparison.
- A UI change needs a screenshot of the affected state. For truncation, include a long label.
- A green check is not acceptance. Say plainly what was not compiled or not tested on a real machine (Windows/DirectML, macOS/CoreML, Linux) instead of implying it was.

## CI and releases

- CI (Lint, Test, and Build, including macOS) must be fully green before merge, and merging also needs explicit maintainer approval for that pull request. A red main spams the maintainer with failure notices. Lint is `cargo fmt` + `cargo clippy -- -D warnings` + the UI format check (oxfmt), linters and typecheck (app and ui); Test runs Vitest and `cargo test --workspace --tests`.
- A macOS job that never gets a runner is GitHub capacity, not a code failure: re-run it, do not "fix" code for it.
- Releases are cut from `v*` tags and build Windows, macOS, and Linux in Actions. Windows ships both a portable ZIP and an NSIS installer; the portable must run without installing Visual C++ (app-local CRT DLLs, `libcef.dll` and friends beside the exe, CEF 156 file list — no `libEGL.dll`/`libGLESv2.dll`/`snapshot_blob.bin`).
- Nightly builds run only when `main` changed since the last nightly and publish a pre-release, never `latest` and never a `v*` tag.
- Workflow files under `.github/workflows/` are uploaded by the maintainer; prepare the file and the exact steps instead of assuming you can push it.

## Testing

- Automate the UI through a Chrome DevTools Protocol MCP server connected to `http://127.0.0.1:4000`, the debug build's remote debugging endpoint.
- Capture the canvas with the harness's built-in screenshot tool.
- Do not use computer use on Windows.

## Contributing

- A human reviews the whole diff and can explain every change. Do not submit an unreviewed autonomous patch.
- Keep pull-request titles and bodies impersonal, with no personal mentions, and short: problem, change, and verification. Update the description when later commits change the behavior. Apply one type label and one area label to pull requests opened for this fork.
- Never add an AI assistant as a commit co-author, for example through a `Co-Authored-By` trailer.
