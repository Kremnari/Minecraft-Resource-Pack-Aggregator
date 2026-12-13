# Minecraft Resource Pack Aggregator

A single-user, browser-based (Chrome-only) tool for curating Minecraft resource pack textures across multiple mods and resource packs. It scans an installed mods folder, browses available resource packs, and lets you resolve which texture source to use per item/block icon — then builds a single curated output pack `.zip`, so you're loading one consolidated pack instead of stacking several.

I built it for heavy modpacks like GTNH, where no single resource pack covers every mod and stacking several packs gives you a mix of styles and a lot of missing icons.

<!-- TODO: screenshot of the icon selector with several packs loaded, e.g. docs/screenshot.png -->

## What it does

- **Per-icon source picking:** for every item and block texture, see what each installed pack offers and choose one.
- **Coverage tracking:** shows which textures still have no custom source.
- **Icon editor:** small touch-ups without leaving the tool.
- **Atlas audit:** estimates how big the texture atlas will get, so a pack doesn't push the game past what the GPU can load.
- **CTM authoring:** builds connected-texture tiles and `.properties` files, including the CTM extensions I added to [Angelica](https://github.com/GTNewHorizons/Angelica) (see below).
- **One output pack:** writes a single `.zip` straight into `.minecraft/resourcepacks/`, with the project state saved inside it.

## Related work

The CTM authoring here pairs with my contributions to Angelica, GTNH's renderer:

- [#2047](https://github.com/GTNewHorizons/Angelica/pull/2047) CTM transitions, neighbor detection and influence (merged)
- [#2052](https://github.com/GTNewHorizons/Angelica/pull/2052) CTM mining and breaking overlays (merged)
- [#2068](https://github.com/GTNewHorizons/Angelica/pull/2068) Abutting block detection (merged)
- [#2374](https://github.com/GTNewHorizons/Angelica/pull/2374) Transparency pass and multi-layering (open)

[Angelica-rPack-Showcase](https://github.com/Kremnari/Angelica-rPack-Showcase) is a small resource pack that shows these features in game.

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
