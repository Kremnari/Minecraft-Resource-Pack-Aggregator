# Minecraft Resource Pack Aggregator

A single-user, browser-based (Chrome-only) tool for curating Minecraft resource pack textures across multiple mods and resource packs. It scans an installed mods folder, browses available resource packs, and lets you resolve which texture source to use per item/block icon — then builds a single curated output pack `.zip`, so you're loading one consolidated pack instead of stacking several.

## Branches

- **`master`** (this branch) — the baseline curator: scan mods, browse resource packs, resolve per-icon texture sources, build an output pack. No AI generation, no external network calls.
- **`bulk-included`** — a frozen reference point at the same baseline, kept as-is going forward. Non-PNG assets (`.properties` files, sounds, lang, models, etc.) are bulk-included from whichever pack is highest in `rpack_order`, with no per-asset resolution. This branch exists as a known-behavior reference while that mechanic changes elsewhere.
- **`feature/comfyui-foundation`** — active development. Adds integration with a locally-running ComfyUI server for AI-assisted texture generation, and is where the project is heading next: building a personal resource-pack style rather than purely aggregating others'.

## Quick start

```bash
npm install
npm start           # dev server, http://localhost:9000, Chrome only
npm run build        # production build → dist/
npm run lint          # eslint + stylelint
```

Requires Chrome — the app relies on the File System Access API (`showDirectoryPicker`/`showOpenFilePicker`/`showSaveFilePicker`), which no other browser currently implements. There's no server component and no browser storage (no localStorage/IndexedDB) — all state lives in a `pack_project.json` file inside the output pack `.zip`, which is the sole source of truth across reloads.

## Tech stack

- **Frontend:** Aurelia 2 (conventions-based DI, template binding)
- **CSS:** Tailwind CSS
- **Zip:** JSZip

See `CLAUDE.md` for full architecture/conventions notes and `ARCHITECTURE.md` for the detailed design doc.
