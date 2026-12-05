# Changelog

**English** · [Русский](CHANGELOG.ru.md)

## 2.2.0 — 2026-12-05

- Added English UI through CanvasTTY's locale context: HOME, controls, messages, tooltips and dates. Saved aliases and subscription dates survive language changes.
- Kept the compact toolbar, readable text, account cards and limit rings. Disabled accidental selection inside the plugin while retaining editable fields.
- Verified saved resets from the matching Hermes card, with confirmation, cancellation and existing account/credit checks.
- Removed unsupported host styling and custom window messages. The plugin uses the official SDK on original CanvasTTY. Omitted the ineffective transparency slider; documented missing window appearance APIs.
- Added bilingual READMEs and changelogs, synthetic screenshots and an SDK proposal for background transparency, outer borders and host title selection.
- Validated on official CanvasTTY 2.0.0 without rebuilding the host or installer: 33 renderer/SDK checks with synthetic service data.

Versions 2.1.2–2.1.5 were local candidates, not GitHub releases.

## 2.1.1

- Improved Hermes sign-in feedback and account card alignment.

## 2.1.0

- Added CraftAnything → Hermes integration status with a direct Codex fallback.
