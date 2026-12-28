#!/usr/bin/env bash
set -euo pipefail

# Upload symbols only to ComicEditor's own Sentry project, and only when
# its own build variables are set. The upstream SENTRY_* names are not
# read from the environment, so an inherited one cannot upload symbols to
# upstream's project; without them this is a no-op. A pull request build
# never uploads: it runs the request's code, so a build credential must
# not be usable from it even if one reaches its environment by mistake.
if [ -z "${COMICEDITOR_SENTRY_ORG:-}" ] || [ -z "${COMICEDITOR_SENTRY_PROJECT:-}" ] || [ -z "${COMICEDITOR_SENTRY_AUTH_TOKEN:-}" ]; then
  echo "COMICEDITOR_SENTRY_* not set; skipping symbol upload"
  exit 0
fi
case "${GITHUB_EVENT_NAME:-}" in
  pull_request*)
    echo "Pull request build; skipping symbol upload"
    exit 0
    ;;
esac
export SENTRY_ORG="$COMICEDITOR_SENTRY_ORG"
export SENTRY_PROJECT="$COMICEDITOR_SENTRY_PROJECT"
export SENTRY_AUTH_TOKEN="$COMICEDITOR_SENTRY_AUTH_TOKEN"

# Upload symbols before stripping; Tauri bundles and signs afterward.
# Symbols only, never the sources they point at.
binary=target/release/ComicEditor
case "$RUNNER_OS" in
  macOS)
    dsymutil "$binary"
    sentry-cli debug-files upload --wait "$binary.dSYM"
    strip -S -x "$binary"
    ;;
  Windows)
    sentry-cli debug-files upload --wait "$binary.exe" "$binary.pdb"
    # Debug information is separate in the PDB, which Tauri does not bundle.
    ;;
  Linux)
    # Upload the full ELF so Sentry also has the unwind information.
    sentry-cli debug-files upload --wait "$binary"
    llvm-strip --strip-debug "$binary"
    ;;
esac
