# Sketrix — Implementation Status

Last updated: 2026-12-19 (UI layer completed this session; see Verification)

## Current phase

Phase 1 (Foundation + UI) is functionally complete, including the educational
UI/UX pass (specified color tokens, collapsible library navigation sidebar,
expandable drawing-tool groups, pen preview, workspace switcher, page/dimension
status info, subject templates). Phases 2–3 are wired to the shell. Phases 4–6
are implemented but not yet fully verified end-to-end. Phase 7: first release
tag **v0.1.0** pushed to trigger CI/release workflows (see Verification).

## Completed

- **App icon (HTML → PNG → platform set)**
  - `src-tauri/icons/icon.html` — HTML/SVG source of truth (JS-generated tapered brush "S").
  - `src-tauri/icons/icon-source.png` (1024) — rendered from the HTML with headless Chrome.
  - `src-tauri/icons/icon.svg` — static synced copy of the same artwork (also `public/favicon.svg`, `src/assets/icon.svg`).
  - Platform set generated with `tauri icon`: `32x32.png`, `64x64.png`, `128x128.png`, `128x128@2x.png`, `icon.png`, `icon.ico`, `icon.icns` — all referenced by `tauri.conf.json`.
- **React UI (previously missing entirely — `src/main.tsx` did not exist)**
  - App shell (`src/app/App.tsx`): top bar, left tool rail (all 33 tools from `TOOL_DEFS`), canvas, right inspector (Style/Page/Layers tabs), page/slide navigator with live thumbnails, notes panel, status bar, toasts, resizable inspector.
  - Home/start screen: template cards, import, recent documents (search/sort/favorite/delete/open), recovery notice.
  - Inspector: pen presets (24 built-in + custom), width/opacity/smoothing/stabilization/texture/nib controls, shape fill/stroke/dash/shadow, connector routing/arrows, text & sticky styling, eraser/lasso/spotlight/laser settings, color palettes + recents + custom palettes, selection actions (move/resize/rotate/opacity, align, distribute, arrange, group, lock, duplicate, delete).
  - Canvas host: engine lifecycle, PDF page bitmap attach, text/sticky/shape text-edit overlay, right-click context menu, drag-and-drop import, image insertion.
  - Dialogs: Export (format/scope/options), Settings (theme/layout/document), Shortcuts reference, Command Palette (Ctrl+K), Import/Export warnings, Recovery, Backups, Confirm.
  - Presenter overlay: second engine in present mode, prev/next, timer, speaker notes, blank screen, laser/spotlight/pen tools.
  - Keyboard shortcuts hook (undo/redo/save/copy/paste/delete/nudge/zoom/tools/pages/F5) and autosave hook.
  - Themes: light / dark / high-contrast CSS-variable tokens wired to Tailwind config channels.
- **Services**
  - `src/services/storage.ts` — unified Tauri IPC + browser-localStorage fallback (documents, recovery, preferences, import/export, native pickers).
  - `src/services/documentActions.ts` — create/open/save/autosave/export (desktop core + browser raster/text fallbacks), import (PDF via PDF.js, images, text/Markdown, Sketrix JSON, desktop PPTX/DOCX via Rust importer with presentation conversion and explicit warnings).
- **Pre-existing type fixes** so `npm run typecheck` is green: `geometry.ts` (connector generics, shape-path narrowing), `renderer.ts` (missing `x` on laid segment; infinite-page thumbnails now frame object bounds), `playwright.config.ts` (`process` without @types/node), `vitest.config.ts` (dropped React plugin — Vitest 2's bundled Vite 5 types clash with app Vite 6).
- **Tests written**: `tests/unit/setup.ts`, `factories.test.ts`, `migration.test.ts`, `stores.test.ts` (21 tests), `tests/e2e/smoke.spec.ts` (create→draw→save→add page; command palette).
- **CI/Release (`.github/workflows/`)**: `ci.yml` (frontend typecheck+unit+build, Rust core tests + independent PDF/PPTX/image validation, Playwright e2e, desktop bundle builds for Linux/Windows/macOS×2) and `release.yml` (validate, then publish GitHub release assets per OS on `v*` tags). Icon step now has a real source file (`icon-source.png`, generated from `icon.html`).

## Partially implemented / not yet verified

- E2E suite written but **not run locally** (no Node/Bun or Playwright browsers in this environment; it runs in CI).
- Desktop (Tauri) bundle build **not run locally** — icon generation verified via Tauri CLI, but `tauri build` itself untested here.
- Presenter overlay, text-edit overlay, PDF import/display and PPTX import conversion are implemented but not yet click-verified end-to-end (only home/create/draw/save were driven in a real browser via CDP).
- Browser fallback limits (honest errors, no silent fakes): PDF/PPTX **export** and PPTX/DOCX **import** require the desktop app; backups are desktop-only; browser SVG export embeds a raster (with warning toast).
- Rust core tests pass locally (23/23); CI still needs its first run (see Remaining).

## Remaining

1. First commit + push, then watch CI (`ci.yml`) go green; fix any environment-specific failures (first real CI run is the true gate).
2. Tag `v0.1.0` to exercise `release.yml` and verify downloadable installers (.msi/.exe, .dmg, .AppImage/.deb/.rpm).
3. Run Playwright e2e in CI; add PDF-annotate and PPTX round-trip e2e specs.
4. Verify exported PDF/PPTX reopen in independent viewers (CI already validates Rust-core fixtures with pypdf/python-pptx/Pillow).
5. Manual QA pass on presenter mode, PDF annotation, and text editing; performance benchmark with large PDFs/decks before claiming targets.
6. `README.md` (not yet created).

## Known limitations & conversion caveats

- Browser preview cannot export PDF/PPTX or import PPTX/DOCX (desktop core required) — the UI says so explicitly instead of failing silently.
- PPTX export uses the Rust core's editable output with disclosed warnings for unsupported elements (shown in the warnings dialog).
- Shortcut overrides are stored in preferences but not yet editable in the UI (the Shortcuts dialog lists the real built-in bindings).

## Verification (exact commands and outcomes)

Local environment has no Node/Bun; commands were run through Deno's Node-compat
equivalents of the `package.json` scripts. CI uses Bun as configured.

- `tsc --noEmit` (via `deno run -A node_modules/typescript/bin/tsc --noEmit`): **PASS** (exit 0, no errors).
- `vite build` (via `deno run -A node_modules/vite/bin/vite.js build`): **PASS** — `dist/` produced, no warnings.
- `vitest run` (via `deno run -A node_modules/vitest/vitest.mjs run`): **PASS — 21/21 tests** (3 files).
- Browser drive-through (headless Chrome + CDP against `vite preview`): home renders; Dotted-whiteboard template creates a document; ballpoint stroke draws and selects; Save persists to the browser library and status bar shows “Saved”; page thumbnail now shows the stroke after the infinite-page thumbnail fix. After the educational UI pass: sidebar counts, grouped toolbar, workspace switcher, pen preview and “Page 1 / 1 · Infinite canvas” status all verified in the same drive-through.
- Release: version 0.1.0 (package.json, tauri.conf.json, both Cargo manifests); tag `v0.1.0` pushed to trigger `.github/workflows/release.yml` (validate → publish installers) and `ci.yml`.
- `tauri icon src-tauri/icons/icon-source.png` (via `deno run -A npm:@tauri-apps/cli@^2 icon …`): **PASS** — full icon set regenerated.
- `cargo test -p sketrix-core --manifest-path src-tauri/Cargo.toml`: **PASS — 23 passed, 0 failed**.
- Playwright e2e: **NOT RUN locally** (no browsers installed) — runs in `ci.yml`.
- `tauri build` (desktop bundles): **NOT RUN locally** — runs in `ci.yml` desktop-build job and `release.yml`.
