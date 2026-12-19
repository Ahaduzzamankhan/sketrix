# AGENTS.md — Sketrix Engineering & Agent Guide

This file is the operational contract for AI coding agents and contributors working in the **Sketrix** repository. Read it fully before modifying code, adding dependencies, or planning a phase.

---

## 1. Project Identity & Mission

**Sketrix** is an offline-first, cross-platform desktop application combining:
- **Interactive Whiteboard** (EasyNote 3–style freehand & teaching canvas)
- **Structured Digital Notebooks** (Microsoft OneNote–style notebooks, sections, pages)
- **Slide-Based Presentations** (Microsoft PowerPoint–style editing, presenter mode, speaker notes)
- **PDF Viewing & Annotation** (high-resolution markup with annotations stored separately from source pages)
- **Flexible Visual Workspace** (Miro-style infinite board, sticky notes, diagrams, connectors)

This is a **full production implementation**, not a prototype, mockup, or UI-only demo. Every visible control must map to real, working logic. Never stop after building a shell or dashboard.

---

## 2. Current Repository Baseline

As of initial scaffolding, only the root configuration files exist:
- `package.json` — scripts and pinned frontend/test dependencies
- `tsconfig.json` — strict TypeScript configuration targeting `ES2022`
- `vite.config.ts` — Vite 6 dev/build config tuned for Tauri 2 (`base: './'`, dev server on `127.0.0.1:1420`, preview on `127.0.0.1:4173`)

Not yet created (must be built following the roadmap in Section 9):
- `src/` (React frontend, Canvas 2D drawing engine, stores, services, themes)
- `src-tauri/` (Tauri 2 shell, Rust core, SQLite storage, importers/exporters)
- `tests/` (`tests/unit`, `tests/e2e`, `tests/fixtures`)
- `vitest.config.ts`, `playwright.config.ts`, `tailwind.config.*`, `postcss.config.*`, `index.html`
- `docs/`, `README.md`, `IMPLEMENTATION_STATUS.md`

Always inspect the live directory tree before starting work; do not assume earlier status notes are still current.

---

## 3. Technology Stack & Hard Constraints

### Configured Frontend Stack (`package.json`)
| Layer | Technology | Version / Notes |
|---|---|---|
| Desktop framework | Tauri 2 | `@tauri-apps/api ^2.1.1`, `@tauri-apps/plugin-dialog ^2.0.1`, `@tauri-apps/cli ^2.1.0` |
| Frontend | React | `react ^18.3.1`, `react-dom ^18.3.1` |
| Language | TypeScript | `^5.6.3` (`strict: true`, `noImplicitOverride`, `noFallthroughCasesInSwitch`) |
| Bundler | Vite | `^6.0.5` (`base: './'`, fixed ports for Tauri & preview) |
| Styling | Tailwind CSS | `^3.4.17` with `postcss ^8.4.49`, `autoprefixer ^10.4.20` |
| State management | Zustand | `^5.0.2` |
| Icons | Lucide | `lucide-react ^0.468.0` |
| PDF rendering | PDF.js | `pdfjs-dist ^4.9.155` (pre-included in `vite.config.ts` `optimizeDeps`) |
| ZIP / OOXML helper | fflate | `^0.8.2` |
| Unit / component tests | Vitest | `^2.1.8` + Testing Library (`@testing-library/react ^16.1.0`, `jsdom ^25.0.1`) |
| E2E tests | Playwright | `@playwright/test ^1.49.1` |

### Required Backend & Rendering Stack
- **Backend**: Rust (`src-tauri/`) with Tauri 2 commands, decoupled from React.
- **Drawing engine**: Custom **Canvas 2D** engine; add **WebGL2** only where benchmarks show real benefit.
- **Document storage**: **SQLite** for indexing, recent files, workspace metadata, preferences, and asset references.
- **Document content**: Versioned **JSON** schema stored with atomic writes.
- **PDF generation**: Maintained Rust PDF library (verify API & maintenance status before adding to `Cargo.toml`).
- **PPTX processing**: Dedicated PPTX parsing/generation libraries (and/or clean OOXML layer using zip/XML crates in Rust or `fflate` on the frontend).
- **UI components**: Clean custom components or shadcn/ui primitives built on Tailwind CSS.

### Hard Bans (Do Not Violate)
- **NO Electron.**
- **NO Svelte.**
- **NO GPUI.**
- **NO React rendering of individual pen strokes.** Never trigger React state updates or component re-renders per pointer movement.
- **NO placeholder/fake data** substituted for real document models, persistence, or I/O.
- **NO silent discarding** of unsupported import/export elements or errors.

---

## 4. Commands & Verification

Use the exact scripts defined in `package.json`:

```bash
npm run dev          # Start Vite dev server (127.0.0.1:1420, strictPort)
npm run typecheck    # Run tsc --noEmit (strict TS verification)
npm run build        # Typecheck + production Vite bundle to dist/
npm run preview      # Serve dist/ at 127.0.0.1:4173 (strictPort)
npm run test         # Run Vitest unit/component tests once (vitest run)
npm run test:e2e     # Run Playwright end-to-end tests
npm run tauri        # Invoke Tauri 2 CLI (e.g., npm run tauri dev / build)
```

Once `src-tauri/` exists, also verify the Rust side:

```bash
cargo check --manifest-path src-tauri/Cargo.toml
cargo test  --manifest-path src-tauri/Cargo.toml
```

### Vite / Tauri Conventions
- Keep `base: './'` in `vite.config.ts` so bundled assets resolve properly inside Tauri.
- Keep `server.watch.ignored` excluding `src-tauri/**`, `tests/e2e/**`, and `tests/fixtures/**`.
- Do not change the `1420` (dev) or `4173` (preview) strict ports without updating Tauri and Playwright configs together.

---

## 5. Target Directory Architecture

Maintain strict separation between UI chrome, canvas rendering, state, services, and Rust core:

```text
sketrix/
├── src/
│   ├── app/               # App shell, routing/mode switching, startup & recovery hooks
│   ├── components/        # Reusable UI primitives (buttons, popovers, panels, tooltips)
│   ├── workspace/         # Whiteboard, Notebook, Presentation, PDF Annotation containers
│   ├── canvas/            # Custom Canvas 2D (+ optional WebGL2) engine, camera, hit-testing, dirty-region renderer
│   ├── drawing-tools/     # 30 tool implementations, stroke smoothing, stabilization, presets, shape recognition
│   ├── document-editor/   # Rich text editor, object transform handles, alignment/snap, layers
│   ├── presentation/      # Slide navigator, presenter mode, speaker notes, timer, spotlight, laser
│   ├── pdf-viewer/        # PDF.js integration, high-DPI page tiling, separate annotation overlay
│   ├── panels/            # Left toolbar, top bar, right inspector, status bar, page/slide navigator
│   ├── dialogs/           # Import/export dialogs, conversion warnings, settings, command palette
│   ├── hooks/             # Reusable React hooks (keyboard shortcuts, resize observers, autosave)
│   ├── stores/            # Zustand stores (document, selection, tools, UI layout, theme, history)
│   ├── services/          # Tauri invoke wrappers, clipboard, drag-and-drop, import/export orchestration
│   ├── themes/            # Light, dark, and high-contrast design tokens
│   └── types/             # Strict TypeScript document schema, stroke, tool, and IPC types
├── src-tauri/
│   ├── src/
│   │   ├── commands/      # Thin Tauri IPC command handlers
│   │   ├── core/          # Shared domain types, error types, validation, config
│   │   ├── drawing/       # Geometry, smoothing, spatial indexing, stroke processing (independent of UI)
│   │   ├── documents/     # Versioned JSON schema, serialization, migrations, crash recovery
│   │   ├── presentation/  # Slide model, notes, presentation metadata
│   │   ├── importers/     # PDF, PPTX/PPT/PPTM/POTX, images, SVG, DOCX, TXT, MD, JSON
│   │   ├── exporters/     # PDF, PPTX, PNG, JPEG, WebP, SVG, HTML, JSON, MD, optional MP4
│   │   ├── storage/       # SQLite index/prefs/recent files, asset store, atomic writes, backups
│   │   └── main.rs
│   └── Cargo.toml
├── tests/
│   ├── unit/              # Vitest unit & component tests
│   ├── e2e/               # Playwright end-to-end tests
│   └── fixtures/          # Sample PDFs, PPTX decks, images, corrupted doc fixtures
├── docs/                  # Architecture notes, document schema spec, import/export fidelity notes
├── IMPLEMENTATION_STATUS.md
└── README.md
```

Rules for boundaries:
1. `src/canvas/` and `src/drawing-tools/` must not import React UI components.
2. `src-tauri/src/` core modules must remain independent of Tauri window/UI types wherever possible; keep `commands/` as thin wrappers.
3. React components subscribe selectively to Zustand slices so high-frequency canvas mutations never stall the UI.

---

## 6. Product Design & UX Standards

Sketrix should feel like crisp, calm, professional desktop software.

### Visual Direction
- Clean, minimal, high-contrast typography and consistent spacing.
- Subtle borders and restrained shadows.
- Carefully crafted **Light**, **Dark**, and **High-Contrast** themes via shared CSS variables/tokens.
- **Avoid**: excessive gradients, neon-purple AI aesthetics, unnecessary glassmorphism, oversized rounded cards, cluttered toolbars, distracting animations.

### Required Workspace Chrome
1. Native desktop title bar integration
2. Top application toolbar
3. Left drawing toolbar
4. Main canvas / workspace
5. Right properties inspector
6. Bottom status bar
7. Optional page / slide navigator
8. Context menus
9. Configurable keyboard shortcuts
10. Command palette

Support resizable side panels and configurable workspace layouts. Every interactive control must have tooltips and accessible labels.

---

## 7. Core Functional Requirements

### A. Workspace Modes
- **Infinite Whiteboard**: infinite pan/zoom, grid & dot backgrounds, multiple boards, multiple layers, sticky notes, images, shapes, freehand strokes, rich text, connectors, grouping & alignment.
- **Notebook**: multiple notebooks, sections and pages, page templates, custom dimensions, portrait/landscape, duplicate/reorder, backgrounds, navigation.
- **Presentation**: slide-based editing, navigator, duplicate/reorder, custom slide dimensions, presenter mode, live annotations, speaker notes, timer, blank screen, transitions where supported, export.
- **Document Annotation**: PDF.js viewer, page navigation, zoom, pen/highlight/text/shape/comment annotations kept **separate** from original PDF content, persistent annotations, annotated PDF export.

### B. Advanced Pen & Drawing Engine
Implement **30 distinct tools** with **20+ built-in pen presets**:
- **Writing (1–10)**: Ballpoint pen, Fountain pen, Pencil, Brush pen, Calligraphy pen, Marker, Highlighter, Technical pen, Textured pen, Laser pointer.
- **Shapes (11–22)**: Straight line, Arrow, Double arrow, Rectangle, Rounded rectangle, Circle, Ellipse, Triangle, Polygon, Star, Freeform shape, Connector.
- **Editing (23–30)**: Pixel eraser, Stroke eraser, Object eraser, Lasso selection, Object selection, Hand/pan tool, Shape recognition, Spotlight.

Stroke model must capture: coordinates, pressure, timestamp, tilt (when available), stroke width, color, opacity, tool type, and smoothing parameters.

Customization: thickness, color picker, custom colors, opacity, smoothing, pressure/tilt sensitivity, line stabilization, stroke preview, custom presets, recent colors, custom palettes.

Rendering: low-latency Pointer Events (mouse, touch, stylus), `requestAnimationFrame` loop, dirty-region or layered incremental redraws (static committed canvas + active stroke overlay), zero React re-renders per pointer move.

### C. Editing, History & Precision
Undo/redo (multi-level, memory-conscious), copy/paste/cut/duplicate, multi-object selection, move/resize/rotate (preserving document coordinates), group/ungroup, lock/unlock, z-order (bring forward/send backward), align/distribute, snap to grid & objects, rulers, guides, selection handles, clipboard integration (including images), drag-and-drop files.

### D. Text & Typography
Editable rich text objects supporting font family, size, weight, italic/underline, alignment, line spacing, letter spacing, text color, background color, resizing, bullet & numbered lists, hyperlinks, rotation, and grouping.

### E. Shapes, Diagrams & Recognition
Basic geometry, arrows, flowchart shapes, UML-style connectors, mind-map nodes, straight & curved connectors with connection anchors, fill/border/border style/opacity/shadow, custom SVG shapes, and freehand shape recognition converting rough strokes into editable geometry.

### F. Import Pipeline
- **Formats**: PDF, PPTX, PPT (where feasible), PPTM (treat macros strictly as inert content—never execute), POTX, PNG, JPEG, WebP, SVG, GIF (animation where supported), DOCX, TXT, Markdown, JSON (Sketrix native).
- **PPTX fidelity (critical)**: build a real presentation conversion layer—not slide screenshots. Preserve dimensions, slide order, text, fonts/formatting, images, shapes, basic geometry, colors, backgrounds, tables, notes, and embedded media where supported. Emit explicit conversion warnings for anything degraded or unsupported.
- **PDF fidelity**: preserve page dimensions & order, render vector/raster sharply at any zoom, keep annotations separate from underlying pages, support multipage lazy loading.

### G. Export Pipeline
- **Formats**: PDF, PPTX, PNG, JPEG, WebP, SVG, HTML, JSON, Markdown, and MP4 (for presentation recordings, if supported).
- **Scopes**: current page, selected pages, entire notebook, current slide, entire presentation, selected objects, selected canvas region.
- **PPTX export**: emit **editable** PowerPoint slides by default (dimensions, text boxes, formatting, images, shapes, basic connectors, backgrounds, order). Use controlled raster fallbacks only for unsupported elements and notify the user about reduced editability.
- **PDF export**: preserve page dimensions, backgrounds, text, images, shapes, annotations, multipage output, and configurable image resolution.

### H. Document Schema, SQLite Storage & Resilience
Every Sketrix document uses a versioned JSON schema containing: document metadata, schema version, workspace type, page definitions, slide definitions, canvas dimensions, layers, objects, drawing strokes, background settings, embedded assets, and app metadata.

SQLite stores: document index, recent files, workspace metadata, user preferences, and asset references.

Mandatory reliability features:
- Offline-first by default (no network dependency required for core workflows).
- Atomic file writes (write temp file → flush/fsync → rename).
- Autosave + manual save + configurable backup snapshots.
- Crash recovery and recovery paths for corrupted documents.
- Versioned schema migrations with unit tests.
- Asset lifecycle management (avoid orphaned blobs and unbounded RAM).

---

## 8. Engineering Standards & Performance Discipline

1. **Strict TypeScript**: no `any` leaks across domain boundaries, handle every `switch` exhaustively (`noFallthroughCasesInSwitch`), keep `npm run typecheck` green.
2. **Error Handling**: surface clear, actionable user-facing errors for I/O, import, export, and recovery failures. Never swallow errors or silently drop document content.
3. **No Fake Controls**: do not ship buttons, menu items, or inspector fields that do nothing or display stubbed success messages.
4. **Performance**: benchmark before claiming performance targets. Test with large PDFs, multi-slide decks, thousands of drawing objects, large images, long sessions, and repeated undo/redo. Use lazy page/asset loading, spatial indexing/culling, and avoid unnecessary allocations in the Rust drawing core.
5. **Security**: treat imported files (especially PPTM, SVG, DOCX, HTML) as untrusted input—never execute macros, sanitize rendered SVG/HTML, and validate file paths in Tauri commands.
6. **Dependency Hygiene**: before adding any npm package or Rust crate, verify it is maintained, compatible with Tauri 2 / React 18 / Vite 6, and strictly necessary.
7. **Accessibility**: keyboard navigation across toolbars/dialogs/pages, configurable shortcuts, tooltips, ARIA labels, high-contrast theme, scalable UI.

---

## 9. Implementation Phases & Exit Gates

Build incrementally. At the end of **every** phase: `npm run typecheck`, `npm run build`, relevant Vitest tests, and (once created) `cargo test` must pass, and `IMPLEMENTATION_STATUS.md` must be updated.

1. **Phase 1 — Foundation**: Initialize Tauri 2 (`src-tauri/`), React/TS/Tailwind app shell, workspace layout & resizable panels, theme system (light/dark/high-contrast), versioned document schema & TypeScript types, Vitest & Playwright configs.
2. **Phase 2 — Drawing Engine**: Canvas 2D renderer with camera pan/zoom, Pointer Events & `requestAnimationFrame` loop, writing/shape/editing tools & 20+ presets, erasers, selection/transform/snapping, undo/redo history, layers.
3. **Phase 3 — Document System**: Manual save/open, autosave, SQLite index/prefs/recents, atomic writes, backups, crash recovery, schema migration tests, asset management.
4. **Phase 4 — PDF**: PDF.js import & lazy multipage rendering, high-DPI zoom, separate annotation layer (pen/highlight/text/shape/comment), annotated PDF export.
5. **Phase 5 — PowerPoint**: PPTX import conversion layer (with warnings), slide model & editing, PPTX export (editable by default + disclosed fallbacks), round-trip fidelity validation.
6. **Phase 6 — Advanced Features**: Full presenter mode (timer, laser, spotlight, notes, live ink, blank screen), notebook workflows, diagrams/connectors/mind maps/sticky notes, shape recognition, command palette, search, drag-and-drop, clipboard images, custom shortcuts.
7. **Phase 7 — Release**: Cross-platform builds, installer configuration, update mechanism, privacy-respecting crash reporting, docs & `README.md`, full E2E QA pass.

---

## 10. Agent Execution Workflow & Testing Contract

1. **Inspect first**: read relevant existing files, `package.json`, `Cargo.toml`, and `IMPLEMENTATION_STATUS.md` before planning edits.
2. **Track status honestly**: maintain `IMPLEMENTATION_STATUS.md` in the repo root recording:
   - Current development phase
   - Completed features
   - Partially implemented features
   - Remaining features
   - Known limitations & conversion caveats
   - Latest verification/test results (exact commands run and pass/fail status)
3. **Test thoroughly**:
   - **Rust**: serialization, migrations, stroke processing, geometry, undo/redo, import/export, atomic writes & recovery, SQLite storage.
   - **React / Frontend**: toolbar interactions, tool selection, inspector edits, page/slide navigation, theme switching, document workflows.
   - **End-to-End (Playwright)**: create doc → draw → edit → save → close → reopen; import PDF → annotate → export PDF; import PPTX → edit slides → export PPTX.
   - **External validation**: verify exported PDF/PPTX files reopen cleanly in independent compatible viewers/software where available.
4. **Never declare completion prematurely**: only mark a feature or phase complete after its tests actually pass and are recorded in `IMPLEMENTATION_STATUS.md`. Do not claim performance targets without measuring them.
