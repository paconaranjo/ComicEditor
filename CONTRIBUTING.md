# Contributing

Thank you for helping improve ComicEditor. Bug fixes, documentation, translations, model-port corrections, and focused product improvements are all welcome.

Everyone participating in the ComicEditor community is expected to follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## Getting started

- Browse the [good first issues](https://github.com/paconaranjo/ComicEditor/contribute) or search existing [issues](https://github.com/paconaranjo/ComicEditor/issues) and pull requests.
- Small bug fixes, documentation improvements, tests, and other focused changes can usually be submitted directly.
- Before starting a new product feature, significant UI change, model or provider integration, platform integration, public API, schema change, or architectural refactor, open an issue and discuss the problem and direction with the maintainers.
- Ask for guidance on [Discord](https://discord.gg/db5KnqSPk) if you are unsure where to begin.

Keep each pull request small and focused on one change. Review the complete diff and run the relevant checks before opening it. Explain what changed and include the verification results so reviewers can help efficiently.

Project rules that apply to every change:

- New user-visible text is translated to Spanish at minimum. Add new keys to all 13 locales with the same schema; untranslated locales use English until translated.
- New interface work starts with a description and a mockup, incorporates the requested changes, and only then moves to implementation. Keep the mockup aligned with the final interface.
- Models are optional downloads from a pinned revision, verified by SHA-256 before use. Academic or non-commercial models are labelled before download, are never packaged, and are never the default.
- Pull-request titles and bodies are impersonal, with no personal mentions. Apply one type label and one area label.
- Merge requires the complete CI to be green, including macOS, plus explicit maintainer approval for that pull request. A macOS job cancelled while queued is relaunched; it is not treated as a code failure.

An open issue, feature request, or working implementation is not a promise that a change will be accepted. Maintainers consider product fit, user value, UX, architecture, performance, security, platform support, dependencies, and long-term maintenance. A feature may be declined, postponed, reduced in scope, or better kept outside the core project.

## AI-assisted contributions

AI tools may assist development or communication, but a human contributor must remain the author and owner of every submission. Do not submit autonomous or unreviewed issues, pull requests, review comments, or security reports.

Personally review the complete diff, verify generated claims against the code, understand and be able to explain every change, and provide the same relevant tests and evidence expected from any other contribution.

For more details, read the project guidance in [AGENTS.md](AGENTS.md).
