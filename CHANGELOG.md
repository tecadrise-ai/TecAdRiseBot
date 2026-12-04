# Changelog

User-facing changes for TecAdRiseBot, newest first. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Version numbers follow `package.json` / git tags `vX.Y.Z`.

Internal deploy steps stay on this machine (`docs/RELEASE.md`, `scripts/publish-release.py`). They are not part of this file.

## [Unreleased]

Work on `master` after **0.1.7** that is not in a tagged installer yet.

## [0.1.7] — 2026-12-03

### Added

- BYOK MCP search then execute (no full tool-schema dump to the model)
- Live used-tool labels in chat
- Host `list_dir` / `read_file` / `write_file` / `shell` for BYOK
- Custom BYOK provider preset

### Changed

- Thinking is kept across BYOK tool rounds
- OpenRouter 429 waits and retries
- No 24-round cap on the BYOK tool loop

Keys stay in `secrets.bin`.

## [0.1.6] — 2026

### Added

- Fal HTTP connector
- Drafts, auto-continue, Owner toggle, menus

## [0.1.5] — 2026

### Fixed

- BYOK preset TypeScript so the Windows installer builds

## [0.1.4] — 2026

### Changed

- Settings → Updates shows **TecAdRiseBot** and the app version

## [0.1.3] — 2026

### Added

- Settings → Updates checks tecadrise.ai for a newer installer
- Publish only when the git tag matches the exe

[Unreleased]: https://github.com/tecadrise-ai/TecAdRiseBot/compare/v0.1.7...HEAD
[0.1.7]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.7
[0.1.6]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.6
[0.1.5]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.5
[0.1.4]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.4
[0.1.3]: https://github.com/tecadrise-ai/TecAdRiseBot/releases/tag/v0.1.3
