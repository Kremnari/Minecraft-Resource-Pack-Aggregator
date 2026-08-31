# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm start           # dev server (vite, http://localhost:9000, auto-opens Chrome except in CI)
npm run build       # production build (vite build) → dist/
npm run lint        # lint:js + lint:css
npm run lint:js     # eslint "src/**/*.{js,ts}"
npm run lint:css    # stylelint "src/**/*.css"
```

There is no test suite/runner configured in this repo (no `test` script, no test files) — do not assume Jest/Vitest/Karma exist. `pretest` only runs lint. When verifying changes, rely on `npm run lint`, `npm run build`, and manual exercise via `npm start` in Chrome (File System Access API requires Chrome; other browsers will not work for the core flows).

## Architecture

`ARCHITECTURE.md` at the repo root is the authoritative, detailed design doc (service responsibilities, DI graph, per-component bindings, build/save sequences, `resolveAsset` algorithm) — read it before making non-trivial changes rather than re-deriving structure from source. A few things it states as aspirational/planned differ from the actual repo layout:

- Real entry points are `src/main.js` (calls `Aurelia.app(MyApp).start()`) and `src/my-app.js`/`.html` — not `app.js`/`app.html`.
- Source lives under `src/components/` and `src/services/` (not top-level `components/`/`services/`).
- There is a `src/components/icon-selector-panel.js`/`.html` component (the `#iconSelectorPanel` sub-panel) in addition to the five components ARCHITECTURE.md lists by filename.
- Despite ARCHITECTURE.md's "Notes for Claude Code" saying "Do not add a bundler/build step — CDN imports only," the project **does** use Vite (`@aurelia/vite-plugin`, `vite-plugin-babel`, `@tailwindcss/vite`) as its actual build tool — this is the real, working setup; treat that note as outdated rather than removing Vite.
- ARCHITECTURE.md's pseudocode (jar-scan filter regex, icon-nav tree, `resolveAsset` candidate check, pack-builder mcmeta pairing) still says `items|blocks` in several places (e.g. `/^assets\/([^/]+)\/textures\/(items|blocks)\//`). The real code in `jar-scanner.js`, `project-store.js`, `icon-nav.js`, and `pack-builder.js` was generalized to cover **every** `textures/` subfolder (gui, entity, colormap, etc.), not just items/blocks — treat those specific regex/filter snippets as outdated, the surrounding algorithm description (mcmeta-follows-the-png, last-wins order, etc.) still holds.

Conventions that do hold in the real code and matter when editing:
- Services are DI singletons via `@singleton()`; components/services obtain them with `resolve(ServiceClass)` (constructor-position field initializers), not `@inject`.
- `ProjectStore` (`src/services/project-store.js`) is the single source of runtime state — components read/write through it (`store.project`, `store.modIndex`, `store.rpackIndex`) and call `store.markDirty()` after mutations; never set `isDirty` directly.
- Asset override keys use the format `modid:<subfolder>/<relpath>` for **any** `textures/` subfolder — not just `items/`/`blocks/`; `gui/`, `entity/`, `colormap/`, etc. are all navigable and individually overridable the same way (see `assetKeyToTexturePathCandidates`/`assetKeyFromTexturePath` in `project-store.js`). A legacy `modid:itemname` (no subfolder prefix) form is still read for backward compatibility via `getAssetOverride`/`_legacyAssetKey`, but it only ever resolves against `items/`/`blocks/`; new writes should use the modern `<subfolder>/<relpath>` form.
- The Product Spec below still describes gui/entity/sounds/lang as "not previewed... bulk-included" — that's now outdated for **textures/** subfolders specifically: `jar-scanner.js`, `icon-nav.js`, and `pack-builder.js`'s per-asset override + `.mcmeta`-follows-the-png logic all cover every `assets/<modid>/textures/**/*.png`, not just items/blocks. Only non-`textures/` assets (sounds, lang, models) remain bulk-include-only with no per-asset UI.
- No router (Aurelia Router is a dependency but unused for navigation) — panel/view switching is state-driven through `ProjectStore`, not routes.
- No `localStorage`/`sessionStorage`/`indexedDB`, no `fetch`/`XMLHttpRequest` (except `ComfyUIClient`'s deliberate exception — see Tech Stack) — all persistence is via the File System Access API through `FileSystemService`, and the output pack zip (`pack_project.json`) is the sole source of truth across reloads.
- FileSystem directory/file handles do not survive a page reload; expect re-prompting each session, and always `await handle.queryPermission({ mode })` before reusing a handle after any async gap.
- Only Chrome is a supported target (File System Access API); don't add polyfills or fallbacks for other browsers.

## Product Spec

A single-user, browser-based (Chrome-only) tool for curating Minecraft resource pack textures across multiple mods. The app scans an installed mods folder, browses available resource packs, and lets the user resolve which texture source to use per item/block icon. The output is a valid Minecraft resource pack `.zip` that consolidates chosen textures, stored inside the user's `/resourcepacks/` directory.

**Primary goals:**
- Reduce loading overhead: one curated pack instead of stacking multiple
- Track what textures still lack a custom source (user-supplied or rPack)
- Store all project state inside the output `.zip` itself — no browser storage, no server

---

## Tech Stack

- **Frontend framework:** Aurelia 2 (conventions-based, DI, template binding)
- **CSS:** Tailwind CSS utility classes
- **Target browser:** Google Chrome only (requires File System Access API)
- **Zip:** JSZip (standard zip, no exotic options needed)
- **No fetch/HTTP requests, with one deliberate exception:** `ComfyUIClient` (`src/services/comfyui-client.js`) talks to a user-configured, locally-running ComfyUI server over `fetch`/`WebSocket` — agreed as an explicit carve-out (2026-08-30) on the basis that the target is a local LAN service, not a third-party/external API. Everything else remains local file I/O via File System Access API — see `docs/superpowers/specs/2026-08-30-comfyui-foundation-design.md`.

---

## Chrome File System Access API — Key Constraints

- `showDirectoryPicker()` returns a `FileSystemDirectoryHandle` — grants read/write for that tree
- Selecting the base `.minecraft` folder grants access to `/mods/`, `/resourcepacks/`, etc. within it
- **External rPack folders** (outside `.minecraft`) require their own separate `showDirectoryPicker()` calls
- Handles **do not persist across page reloads** — user must re-select directories each session
- The app stores directory *names/labels* in the project file as hints so the UI can prompt re-selection by name

---

## Directory Structure (Runtime)

```
<base .minecraft folder>/          ← user selects this once
  mods/                            ← scanned for .jar files (read-only)
  resourcepacks/
    <OutputPackName>/              ← the live output rPack (read/write)
      pack.mcmeta
      pack_project.json            ← project file (see schema below)
      assets/
        <modid>/
          textures/
            items/
            blocks/

<external rPacks folder(s)>/       ← user selects separately, read-only
  SomeResourcePack/
  AnotherPack/
```

---

## App File Structure

Keep it minimal — this does not need to be an extensible framework project:

```
index.html
app.js               ← Aurelia 2 root, bootstraps app
components/
  mod-list.js/.html
  rpack-list.js/.html
  icon-nav.js/.html
  icon-selector.js/.html
  project-controls.js/.html
services/
  file-system.js     ← all FileSystem API interaction
  jar-scanner.js     ← reads mod .jars, extracts texture paths
  rpack-loader.js    ← reads rPack folders, maps textures
  pack-builder.js    ← assembles and writes output zip via JSZip
  project-store.js   ← runtime state, autosave logic
```

---

## Project File Schema (`pack_project.json`)

Lives inside the output rPack zip alongside `pack.mcmeta`.

```json
{
  "pack_meta": {
    "name": "My Curated Pack",
    "description": "",
    "pack_format": 3,
    "mc_version": "1.12.2"
  },
  "rpack_order": ["PackC", "PackB", "PackA"],
  "external_rpack_dirs": ["My External RPacks Folder"],
  "path_remaps": {
    "PackA": {
      "assets/modid/textures/items/old_name.png": "assets/modid/textures/items/new_name.png"
    }
  },
  "assets": {
    "modid:item_name": "PackA",
    "modid:other_item": "!",
    "modid:reverted_item": "-"
  }
}
```

### Asset Override Values

| Value | Meaning |
|-------|---------|
| `"PackName"` | User explicitly chose this rPack as the texture source |
| `"!"` | User-supplied texture — file already placed in output pack manually |
| `"-"` | Revert to modJar original — exclude from output pack override |
| *(key absent)* | Unresolved — only modJar texture available, or not yet reviewed |

### Processing Order (important — applied in this sequence)

1. Walk `rpack_order` in **last-out-wins** order (last entry = highest priority)
2. Apply `path_remaps` per-pack **before** merging that pack's assets
3. Apply `assets` overrides on top of the merged result

---

## Minecraft Asset Path Conventions

### 1.7.10 (pack_format: 1)
```
assets/<modid>/textures/items/<name>.png
assets/<modid>/textures/blocks/<name>.png
```

### 1.12.2 (pack_format: 3)
```
assets/<modid>/textures/items/<name>.png
assets/<modid>/textures/blocks/<name>.png
```

Both 1.7.10 and 1.12.2 use the same `items/` + `blocks/` split (the unified `item/` path is 1.13+). The `mc_version` field in pack_meta is a selector in projectControls — do not attempt to auto-detect from jar names (not a priority).

### Mod JAR scanning
- Mod jars are standard zips — use JSZip to read them
- Scan for entries matching `assets/*/textures/items/**` and `assets/*/textures/blocks/**`
- Extract modid from the path segment after `assets/`
- Item/block icons are the primary target; other asset types (gui, entity, sounds, lang) are **not previewed** — they are included automatically via rpack_order without user review

---

## Texture Resolution Strategy

For item/block icons:
- If key exists in `assets` overrides → apply override rule
- Else walk rpack_order (last = highest priority) to find first match
- Else fall back to modJar embedded texture
- Items with no rPack or user texture are flagged as "unresolved" in the UI

For all other asset types (gui, entity, sounds, lang, etc.):
- Pulled from rpack_order automatically, last-wins
- No per-asset UI — treated as bulk include
- No preview shown to user

---

## UI Sections (HTML `<section>` tags)

### `#projectControls`
- Load base `.minecraft` directory (FileSystem picker)
- Load additional external rPack source folders (multi-select, additive)
- Pack metadata fields: name, description, pack_format dropdown, mc_version selector
- Autosave toggle (on/off)
- Autosave interval dropdown (standard options: 1min, 5min, 10min, 30min) — default 10min, stored as class variable, changeable via browser console
- Manual Save / Build & Export buttons

### `#modList`
- Lists all mods found in `/mods/` folder (read from .jar filenames)
- Shows count of icons per mod and resolution status (resolved / unresolved / user-supplied)
- Click to filter `#iconNav` and `#iconSelector` to that mod

### `#rPackList`
- Lists all available rPacks (from `/resourcepacks/` and external folders)
- Shows which are in `rpack_order` and their priority position
- Drag-to-reorder for priority
- Indicates which is the current output pack (locked, not reorderable as source)
- Path remap editor per pack (old path → new path entries)

### `#iconNav`
- Tree/path navigation mirroring the modJar asset structure
- `assets/<modid>/textures/items/` and `.../blocks/` as navigable nodes
- Allows renaming a subfolder path for inclusion (writes a path_remap entry)
- Filtered by current mod selection from `#modList`

### `#iconSelector`
- Grid of texture icons for the current nav context
- Each icon shows: current selected source label, resolution state
- States indicated visually:
  - Auto-included (from rpack_order, no explicit override)
  - User-selected (explicit `"PackName"` in assets)
  - User-supplied (`"!"`)
  - Reverted to mod (`"-"`)
  - Unresolved (no rPack coverage, mod texture only)
- Click icon → opens source picker: list of rPacks that have this texture + "user-supplied" + "revert to mod" options
- **Drag-and-drop area** on each icon (or a panel when icon is selected) for dropping a user-supplied texture file

### `#iconSelectorPanel` (sub-panel, opens on icon click)
- Preview of current texture (enlarged)
- Side-by-side comparison of available sources (modJar, each rPack that has it)
- Drop zone for user-supplied texture
- Source selection buttons

---

## Session / State Management

- **Runtime state** lives in a `ProjectStore` service class (Aurelia singleton via DI)
- **No browser localStorage / sessionStorage / IndexedDB** — all state is in-memory at runtime
- **Autosave** refreshes the zip on the configured interval if `isDirty` flag is set
- **Manual save** available at any time via projectControls
- **Zip is the source of truth** — on load, the app reads `pack_project.json` from the first `.zip` in `/resourcepacks/` that contains this file
- On reload, user re-selects directories; project file is re-read from the zip

### Autosave class variable (console-accessible)
```js
// In ProjectStore:
this.autosaveIntervalMs = 10 * 60 * 1000; // changeable at runtime
```

---

## Output Pack Build Process

1. Start with a fresh JSZip instance
2. Write `pack.mcmeta` from pack_meta
3. Walk `rpack_order` (lowest priority first), copy all non-item/block assets verbatim (last-wins)
4. Apply `path_remaps` during copy for each pack
5. Walk `rpack_order` for item/block textures — last-wins unless overridden
6. Apply `assets` overrides:
   - `"PackName"` → copy from that specific pack
   - `"!"` → copy from existing output pack's assets folder (user-supplied file already there)
   - `"-"` → copy from modJar (or omit if modJar texture is the default anyway)
7. Write `pack_project.json`
8. Generate zip with standard compression
9. Write to `<outputPackName>.zip` in `/resourcepacks/` via FileSystem API

---

## Known Constraints & Non-Goals (current scope)

- Single user — no auth, no sharing, no collaboration features
- No HTTP requests, no CDN, no external APIs — except `ComfyUIClient`'s deliberate, explicit exception for talking to a user's local ComfyUI server (see Tech Stack above)
- No support for 1.13+ asset paths (unified `item/` folder) in this version
- Entity/GUI/sound/lang assets not previewed — bulk-included from rpack_order
- Only the first rPack zip containing `pack_project.json` is loaded as the active project
- FileSystem handles must be re-selected on each page load (browser limitation)
- Mod jar auto-detection of MC version not implemented — manual selector only
