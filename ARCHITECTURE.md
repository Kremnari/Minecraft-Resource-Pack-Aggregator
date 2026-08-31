# MC Resource Pack Icon Curator — Architecture

## Bootstrap & Entry Point

The Aurelia2 project will be a pregenerated skeleton, with an app.html that has sections as a starting point.

## Aurelia 2 Conventions Used

This project uses **conventions-based** Aurelia 2 throughout:

- Custom elements defined as plain classes with `@customElement` decorator or
  matched by filename convention (`mod-list.js` + `mod-list.html`)
- DI via constructor injection using `resolve()` or `@inject` decorator
- Reactive binding via `@observable` or plain property + `@watch`
- No Aurelia Router — navigation state is managed manually in `ProjectStore`
  (the app is a single view with panel-switching, not multi-page)

---

## Service Layer

All services are **singletons** registered with Aurelia's DI container. Components
receive them via constructor injection. Services never import from components.

```
Services (singletons, no UI)
│
├── FileSystemService       — FileSystem API handles, directory I/O
├── JarScannerService       — reads .jar files via JSZip, extracts texture index
├── RPackLoaderService      — reads rPack folders, builds texture availability map
├── PackBuilderService      — assembles and writes output zip
└── ProjectStore            — runtime state, dirty flag, autosave timer
```

### Dependency graph

```
Components
  └── inject ProjectStore (read/write state, dispatch actions)
  └── inject FileSystemService (direct file ops where needed)

ProjectStore
  └── inject FileSystemService
  └── inject PackBuilderService

PackBuilderService
  └── inject FileSystemService
  └── inject JarScannerService
  └── inject RPackLoaderService

JarScannerService
  └── inject FileSystemService

RPackLoaderService
  └── inject FileSystemService
```

Components should **not** inject JarScannerService, RPackLoaderService, or
PackBuilderService directly — all orchestration goes through ProjectStore.

---

## ProjectStore — Central State

`ProjectStore` is the single source of truth for runtime state. It holds
everything that would otherwise be scattered across components.

```js
// services/project-store.js
import { singleton } from 'aurelia';

@singleton()
export class ProjectStore {

  // ── Directory handles (re-acquired each session) ──────────────────────
  minecraftDirHandle   = null;   // base .minecraft folder
  modsHandle           = null;   // derived: .minecraft/mods/
  resourcepacksHandle  = null;   // derived: .minecraft/resourcepacks/
  outputPackHandle     = null;   // the live output rPack folder handle
  externalRPackHandles = [];     // user-added external rPack folder handles

  // ── Scanned data (built at load time) ────────────────────────────────
  modIndex    = new Map();   // modid → { jarHandle, textures: Set<path> }
  rpackIndex  = new Map();   // packName → { handle, textures: Map<path, fileHandle> }

  // ── Project file contents (mirrors pack_project.json) ─────────────────
  project = {
    pack_meta: { name: '', description: '', pack_format: 3, mc_version: '1.12.2' },
    rpack_order: [],
    external_rpack_dirs: [],
    path_remaps: {},
    assets: {}
  };

  // ── UI navigation state ───────────────────────────────────────────────
  selectedModId    = null;
  selectedNavPath  = null;   // current iconNav path
  selectedAssetKey = null;   // currently open icon in detail panel

  // ── Autosave ──────────────────────────────────────────────────────────
  autosaveEnabled     = true;
  autosaveIntervalMs  = 10 * 60 * 1000;   // changeable via console
  isDirty             = false;
  #autosaveTimer      = null;

  // ── Derived / computed helpers ────────────────────────────────────────

  /** Returns the resolved source for a given 'modid:itemname' key */
  resolveAsset(key) { /* see Texture Resolution section */ }

  /** Mark state changed, schedule autosave if enabled */
  markDirty() {
    this.isDirty = true;
    if (this.autosaveEnabled && !this.#autosaveTimer) {
      this.#autosaveTimer = setTimeout(() => this.save(), this.autosaveIntervalMs);
    }
  }

  async save() { /* delegates to PackBuilderService */ }

  startAutosave() { /* (re)starts timer */ }
  stopAutosave()  { clearTimeout(this.#autosaveTimer); this.#autosaveTimer = null; }
}
```

---

## FileSystemService

Wraps all FileSystem Access API calls. Nothing else should call
`showDirectoryPicker`, `getFileHandle`, etc. directly.

```js
// services/file-system.js
@singleton()
export class FileSystemService {

  /** Prompt user to select a directory */
  async pickDirectory(id, mode = 'read') { ... }

  /** Walk a DirectoryHandle recursively, yield { path, handle } */
  async *walkDirectory(dirHandle, prefix = '') { ... }

  /** Read a file handle as ArrayBuffer */
  async readFile(fileHandle) { ... }

  /** Write bytes to a path inside a DirectoryHandle (creates if needed) */
  async writeFile(dirHandle, path, arrayBuffer) { ... }

  /** Get a child DirectoryHandle by name, optionally creating it */
  async getSubDir(dirHandle, name, create = false) { ... }

  /** List immediate children of a DirectoryHandle */
  async listEntries(dirHandle) { ... }
}
```

Key implementation notes:
- `pickDirectory` wraps `showDirectoryPicker({ mode })` — use `mode: 'readwrite'`
  for the base `.minecraft` folder, `mode: 'read'` for external rPack folders
- `walkDirectory` is an async generator — callers use `for await`
- Always request `readwrite` on `.minecraft` at initial pick so `/resourcepacks/`
  write access is available without a second prompt

---

## JarScannerService

Reads mod `.jar` files (which are zips) and builds the mod texture index.

```js
// services/jar-scanner.js
@singleton()
export class JarScannerService {

  /**
   * Scan all .jar files in modsHandle.
   * Returns Map<modid, { jarName, textures: Set<internalPath> }>
   * Only indexes assets/*/textures/items/** and assets/*/textures/blocks/**
   */
  async scanMods(modsHandle) { ... }

  /**
   * Extract a single texture from a jar as a Blob/ArrayBuffer.
   * jarHandle is a FileSystemFileHandle.
   */
  async extractTexture(jarHandle, internalPath) { ... }
}
```

Implementation notes:
- Use `JSZip.loadAsync(arrayBuffer)` to open each `.jar`
- Filter zip entries with: `/^assets\/([^/]+)\/textures\/(items|blocks)\//`
- `modid` is captured from group 1 of that regex
- Store the `FileSystemFileHandle` on the jar entry in modIndex so textures can
  be extracted on demand (don't read all textures upfront)

---

## RPackLoaderService

Reads available resource pack folders and builds a texture availability map.

```js
// services/rpack-loader.js
@singleton()
export class RPackLoaderService {

  /**
   * Scan a directory of resource packs (resourcepacksHandle or external handle).
   * Returns Map<packName, { dirHandle, textures: Map<internalPath, fileHandle> }>
   * Skips the output pack (identified by presence of pack_project.json).
   */
  async scanRPackDir(dirHandle, outputPackName) { ... }

  /**
   * Check a single rPack folder for pack_project.json.
   * Returns parsed JSON or null.
   */
  async tryLoadProjectFile(packDirHandle) { ... }

  /**
   * Read a texture file from an rPack as ArrayBuffer.
   */
  async readTexture(packName, internalPath) { ... }
}
```

Implementation notes:
- An rPack folder is valid if it contains `pack.mcmeta`
- `textures` map uses the internal asset path as key:
  `assets/<modid>/textures/items/<n>.png`
- The output pack is excluded from the source index (it's the destination,
  not a source) — but user-supplied textures already in it are read separately
- When scanning `/resourcepacks/` for the project file on startup, check each
  `.zip` with JSZip — use the first one that has `pack_project.json`

> **Zip vs folder rPacks:** The `/resourcepacks/` directory may contain either
> `.zip` files or unzipped folders. The output pack is an unzipped folder
> (written live by the app). Source rPacks in `/resourcepacks/` may be either
> format — handle both. External rPack dirs are assumed to be unzipped folders.

---

## PackBuilderService

Assembles the final output. Called by ProjectStore on save/export.

```js
// services/pack-builder.js
@singleton()
export class PackBuilderService {

  /**
   * Full build: assembles zip from current project state, writes to outputPackHandle.
   * This is the "Build & Export" action.
   */
  async buildZip(project, modIndex, rpackIndex, outputPackHandle) { ... }

  /**
   * Live save: only refreshes pack_project.json and user-supplied textures
   * inside the existing outputPackHandle folder. Does not re-copy all rPack assets.
   * This is what autosave and manual Save call.
   */
  async saveProjectFile(project, outputPackHandle) { ... }
}
```

### Build sequence (full build)

```
1. new JSZip()
2. write pack.mcmeta  ← from project.pack_meta
3. for each pack in rpack_order (index 0 = lowest priority):
     a. apply path_remaps for this pack
     b. copy every asset in the pack (last-wins by iteration order),
        except: the pack's own pack.mcmeta (ours from step 2 always wins),
        and item/block .png.mcmeta files (handled in 3c, not bulk last-wins)
     c. for each item/block .png copied in 3b, also copy its .png.mcmeta
        sibling from that SAME pack if present (animation metadata follows
        the texture it belongs to — it is never resolved independently)
4. apply assets overrides — each branch copies the .png.mcmeta sibling
   from the same resolved source alongside the .png, same rule as 3c:
     "PackName" → overwrite with that pack's .png (+ its .mcmeta if present)
     "!"        → read from outputPackHandle/assets/... (user-supplied,
                  already there; + its .mcmeta if the user placed one)
     "-"        → overwrite with modJar version (+ its .mcmeta if present
                  in the jar)
5. write pack_project.json
6. jszip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
7. write zip bytes to outputPackHandle parent via FileSystemService
```

> **Why .mcmeta doesn't use bulk last-wins:** an animation `.png.mcmeta`
> is meaningless detached from its `.png`. If it were resolved as its own
> independent bulk/override entry, a differently-sourced `.mcmeta` could
> pair with the wrong texture (e.g. wrong frame count/order) whenever its
> pack ranks differently than the pack that won the `.png`. So `.mcmeta`
> always rides along with whichever source actually provided the `.png`
> — for the default (unresolved) case that's the pack that won the bulk
> last-wins pass in 3c; for an explicit override it's the override's own
> source in step 4. `RPackLoaderService` indexes *all* files in a pack
> (not just item/block textures) precisely so both the generic bulk copy
> and these sibling `.mcmeta` lookups have something to find.

### Live save (autosave / manual Save)

Only writes `pack_project.json` back into the output folder — does not
re-process all textures. This is intentionally lightweight so autosave is fast.

---

## Component Architecture

Components are thin — they bind to `ProjectStore` and dispatch actions. No
business logic lives in components.

### app.js / app.html

Root element. Imports and registers all child components. Holds the top-level
layout. On `attached()`, checks if minecraftDirHandle is set and if not, prompts
the user to load their directory.

```js
// app.js
@customElement({ name: 'app', dependencies: [...allComponents] })
export class App {
  store = resolve(ProjectStore);

  async attached() {
    if (!this.store.minecraftDirHandle) {
      // UI will show "load directory" prompt via binding
    }
  }
}
```

### project-controls.js

Handles all directory selection and pack metadata editing. All actions call
through to `ProjectStore`.

Key bindings:
- `loadMinecraftDir()` → `FileSystemService.pickDirectory` → sets handles on store
- `addExternalRPackDir()` → appends to `store.externalRPackHandles`
- `store.project.pack_meta.*` → two-way bound to input fields
- `store.autosaveEnabled` → bound to toggle
- `store.autosaveIntervalMs` → bound to dropdown (values in ms)
- `save()` → `store.save()`
- `buildAndExport()` → `PackBuilderService.buildZip(...)`

Autosave interval dropdown options (label → ms value):
```js
[
  { label: '1 min',  value: 60_000 },
  { label: '5 min',  value: 300_000 },
  { label: '10 min', value: 600_000 },   // default
  { label: '30 min', value: 1_800_000 }
]
```

### mod-list.js

Renders the list of discovered mods. Reads from `store.modIndex`.

Per-mod stats are derived at render time:
```js
get modStats() {
  return [...this.store.modIndex.entries()].map(([modid, data]) => {
    const total      = data.textures.size;
    const resolved   = [...data.textures].filter(p => this.store.resolveAsset(modid + ':' + basename(p)) !== 'unresolved').length;
    const userSupplied = ...;
    return { modid, total, resolved, userSupplied };
  });
}
```

Clicking a mod sets `store.selectedModId`.

### rpack-list.js

Renders available rPacks. Two sections: "In project" (ordered list from
`store.project.rpack_order`) and "Available" (all discovered packs not yet added).

- Drag-to-reorder writes back to `store.project.rpack_order` and calls `store.markDirty()`
- Path remap editor: inline expandable per-pack — adds/removes entries in
  `store.project.path_remaps[packName]`
- The output pack row is visually distinct and non-draggable

### icon-nav.js

Tree of asset paths for the currently selected mod. Derived from
`store.modIndex.get(store.selectedModId).textures`.

Paths are grouped into a tree structure: `items/` and `blocks/` as top nodes,
subfolders (if any) as children.

Clicking a leaf path sets `store.selectedNavPath`.

Inline rename field per path node: writes a path_remap entry for all packs
that contain that path.

### icon-selector.js

Icon grid for the current `store.selectedNavPath`. Each tile represents one
texture file.

Per-tile state badge (CSS class driven):
```
auto-included   → rpack_order coverage, no override
user-selected   → assets[key] = "PackName"
user-supplied   → assets[key] = "!"
reverted        → assets[key] = "-"
unresolved      → no rPack coverage, mod only
```

Clicking a tile sets `store.selectedAssetKey`, opening `#iconSelectorPanel`.

Drag-and-drop onto a tile:
- Accept `image/png` drops
- Write file bytes into `outputPackHandle` at the correct asset path
- Set `assets[key] = "!"` in project
- Call `store.markDirty()`

### icon-selector-panel.js (sub-panel)

Shown when `store.selectedAssetKey` is set. Reads from store, writes overrides back.

Contents:
- Enlarged preview of the currently resolved texture (rendered as `<img>` via
  `URL.createObjectURL(blob)`)
- Side-by-side thumbnails: modJar version, then one per rPack that covers this path
- Source selection: clicking a thumbnail sets `assets[key] = packName`
- "Revert to mod" button → `assets[key] = "-"`
- Drop zone (larger, explicit) for user-supplied texture → same logic as tile drop

Blob URLs should be revoked when the panel closes or the key changes to avoid
memory leaks (`URL.revokeObjectURL`).

---

## Texture Resolution (resolveAsset)

Implemented on `ProjectStore` so both components and services can use it.

```js
resolveAsset(key) {
  // key format: "modid:itemname"  (itemname = filename without .png)

  const override = this.project.assets[key];

  if (override === '!')  return { source: 'user',    packName: null };
  if (override === '-')  return { source: 'mod',     packName: null };
  if (override)          return { source: 'rpack',   packName: override };

  // Walk rpack_order last-to-first (highest priority first)
  const [modid, itemname] = key.split(':');
  for (let i = this.project.rpack_order.length - 1; i >= 0; i--) {
    const packName = this.project.rpack_order[i];
    const pack     = this.rpackIndex.get(packName);
    if (!pack) continue;

    // Check both items/ and blocks/ (caller may not know which)
    const candidates = [
      `assets/${modid}/textures/items/${itemname}.png`,
      `assets/${modid}/textures/blocks/${itemname}.png`
    ];
    for (const path of candidates) {
      const remapped = this.#applyRemap(packName, path);
      if (pack.textures.has(remapped)) {
        return { source: 'rpack', packName, path: remapped };
      }
    }
  }

  return { source: 'mod', packName: null };  // fall back to jar
}

#applyRemap(packName, path) {
  return this.project.path_remaps?.[packName]?.[path] ?? path;
}
```

---

## Startup Sequence

```
1. User opens index.html
2. app.attached() fires
3. ProjectControls shows "Select .minecraft folder" prompt
4. User picks folder → FileSystemService stores minecraftDirHandle
5. ProjectStore derives modsHandle, resourcepacksHandle
6. RPackLoaderService scans /resourcepacks/ zips for pack_project.json
     → Found: load project, set outputPackHandle, populate project state
     → Not found: show "New Project" flow in projectControls
7. If external_rpack_dirs listed in project file → prompt user to re-select each by name
8. JarScannerService.scanMods(modsHandle) → builds modIndex
9. RPackLoaderService.scanRPackDir(resourcepacksHandle) → builds rpackIndex
10. RPackLoaderService.scanRPackDir(each externalHandle) → merges into rpackIndex
11. UI renders with populated data
12. ProjectStore.startAutosave() if autosaveEnabled
```

---

## Data Flow Summary

```
User action (click, drag, input)
  │
  ▼
Component method
  │
  ├── reads  → store.project / store.modIndex / store.rpackIndex
  └── writes → store.project.assets / store.project.rpack_order / etc.
                └── store.markDirty()
                      └── autosave timer → store.save()
                            └── PackBuilderService.saveProjectFile()
                                  └── FileSystemService.writeFile()
```

Full build is explicitly triggered (Build & Export button) and follows the same
path but calls `PackBuilderService.buildZip()` instead.

---

## Notes for Claude Code

- Do not add a router — all navigation is state-driven via `ProjectStore`
- Do not add a bundler/build step — CDN imports only
- Do not use `localStorage`, `sessionStorage`, or `indexedDB`
- Do not use `fetch` or `XMLHttpRequest`, except inside `ComfyUIClient` (`src/services/comfyui-client.js`) — a deliberate, explicit exception for talking to a user-configured local ComfyUI server; see `docs/superpowers/specs/2026-08-30-comfyui-foundation-design.md`
- Aurelia 2 DI: use `resolve(ServiceClass)` inside custom elements,
  constructor injection in services
- JSZip: always `await jszip.loadAsync(buffer)` before accessing `.files`
- FileSystem API: always `await handle.queryPermission({ mode })` before
  assuming a handle is still valid after any async gap
- Blob URLs for texture previews: always revoke on cleanup
- `isDirty` must be set via `store.markDirty()` — never set directly
- The autosave timer is private (`#autosaveTimer`) — external code uses
  `startAutosave()` / `stopAutosave()`
