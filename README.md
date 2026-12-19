# Sketrix

An offline-first desktop app for teaching and study: an infinite whiteboard, structured notebooks, slide presentations, and PDF annotation — with a professional pen engine and editable PowerPoint import/export. Built with Tauri 2 (Rust core) + React/TypeScript, designed for teachers, lecturers, students, and tutors.

Sketrix runs entirely on your device. Documents are stored locally (SQLite index + versioned JSON files); there is no account, sync server, or telemetry.

## Features

- **Classroom whiteboard** — infinite pan/zoom canvas, dot/grid/lined backgrounds, multiple pages and layers, sticky notes, images, shapes, connectors, grouping and alignment.
- **50+ pen presets across 10 writing tools**, plus shape tools, erasers, lasso/object selection, shape recognition, laser pointer and spotlight. Pressure, tilt, smoothing and stabilization are captured from stylus/mouse/touch via Pointer Events with a `requestAnimationFrame` render loop (no React re-renders while drawing).
- **Notebooks** — A4-style pages with lined/grid/dotted templates, page duplication and reordering, speaker/page notes.
- **Presentations** — slide editor with navigator, presenter mode (timer, notes, laser, spotlight, live pen, blank screen), and PPTX import/export that produces **editable** slides by default (with explicit warnings for anything degraded).
- **PDF classroom** — PDF documents render page-by-page at high DPI; pen/highlighter/text/shape/comment annotations are stored separately from the original PDF and exported with it.
- **Editing** — multi-level undo/redo, copy/paste/duplicate, move/resize/rotate with handles, snap to grid/objects, align/distribute, z-order, lock, groups.
- **Reliability** — atomic saves (temp file → fsync → rename), autosave recovery snapshots, dated backups, schema migrations, crash recovery.

## Getting started

Prerequisites: [Bun](https://bun.sh) (or Node.js 20+) and, for desktop builds, the Rust toolchain plus Tauri 2 system dependencies (see the [Tauri prerequisites guide](https://v2.tauri.app/start/prerequisites/)).

```bash
bun install          # or: npm install

bun run dev          # web preview on http://127.0.0.1:1420 (browser fallback storage)
bun run tauri dev    # full desktop app with Rust core (SQLite, importers/exporters)

bun run build        # typecheck + production web bundle (dist/)
bun run tauri build  # desktop installers (.msi/.exe, .dmg, .AppImage/.deb/.rpm)
```

The browser preview uses the same UI and drawing engine with a localStorage-backed library; PDF/PPTX export and PPTX import require the desktop app (the UI tells you when a feature is desktop-only).

## Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl/⌘+Z / Ctrl+Shift+Z | Undo / redo |
| Ctrl/⌘+S | Save |
| Ctrl/⌘+A, C, X, V, D | Select all, copy, cut, paste, duplicate |
| Delete / Backspace | Delete selection |
| Arrow keys (Shift = ×10) | Nudge selection |
| Ctrl/⌘+ / − / 0 | Zoom in / out / fit page |
| Ctrl/⌘+K | Command palette |
| V / H / B / E / L / T / N | Select / hand / ballpoint / eraser / lasso / text / sticky |
| Space (hold) | Pan |
| Page Up / Page Down | Previous / next page |
| F5 | Present |
| F11 | Full screen |
| Esc | Commit text · close dialog · stop presenting |

## Import & export

Import: PDF, PPTX/PPT/PPTM/POTX (macros treated as inert), PNG/JPEG/WebP/GIF/SVG/BMP/AVIF, DOCX, TXT, Markdown, HTML, Sketrix JSON. Drag files onto the canvas — images land where you drop them; documents open as new files.

Export: PDF, editable PPTX, PNG, JPEG, WebP, SVG, HTML, Markdown and Sketrix JSON — per page, selection, or whole document. Scopes and options (background, notes, raster scale/quality) are chosen in the Export dialog; unsupported elements produce explicit warnings, never silent drops.

## App icon

The icon is designed **HTML-first**: `src-tauri/icons/icon.html` → rendered to `src-tauri/icons/icon-source.png` (1024px) → platform set generated with the Tauri CLI:

```bash
bunx tauri icon src-tauri/icons/icon-source.png
```

A static, synced copy of the artwork lives in `src-tauri/icons/icon.svg`.

## Project layout

```text
src/            React UI (app shell, panels, dialogs, workspace), canvas engine,
                drawing tools, stores (Zustand), services, themes, types
src-tauri/      Tauri 2 shell + Rust core (documents, drawing, importers,
                exporters, SQLite storage) — independent of the UI layer
tests/unit      Vitest unit tests (factories, migration, stores, geometry)
tests/e2e       Playwright smoke tests (create → draw → save)
.github/        CI (typecheck, tests, web build, desktop bundles) and
                Release workflows (tag v* publishes installers)
IMPLEMENTATION_STATUS.md   Honest feature/verification status
```

## CI & releases

Pushing to `main` runs `.github/workflows/ci.yml` (frontend typecheck/unit tests/web build, Rust core tests with independent PDF/PPTX validation, Playwright e2e, and desktop bundle builds for Linux/Windows/macOS). Tagging `vX.Y.Z` runs `.github/workflows/release.yml`, which validates and publishes a GitHub release with installers for Windows (`.msi`/NSIS `.exe`), macOS (`.dmg`, Apple Silicon + Intel), and Linux (`.AppImage`/`.deb`/`.rpm`).

See `IMPLEMENTATION_STATUS.md` for the current verified state of every feature.
