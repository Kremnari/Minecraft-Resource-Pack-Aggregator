# CTM Properties & Texture Authoring Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add CTM `.properties` authoring (validated structured fields) and a rough two-texture composite preview to `mc-rp-agg`, laying groundwork for an Angelica showcase resource pack.

**Architecture:** New `ProjectStore` state (`ctm_textures`, `ctm_properties` arrays) with getters and CRUD methods following the existing `setAssetOverride` mutate/reassign/`markDirty()` pattern. Two new child components (`ctm-combine`, `ctm-properties`) rendered as two new tabs inside `icon-editor`, alongside the existing `Preview`/`Editor`/`Config` tabs. No `pack-builder`/export wiring in this plan — see the spec's explicit deferral.

**Tech Stack:** Aurelia 2 (conventions-based, no manual component registration — `<import from="...">` per template), Tailwind CSS (`@apply` in co-located `.css` files, auto-bundled by filename convention, no explicit import needed), vanilla JS, no test runner (verification is `npm run lint` / `npm run build` / manual exercise in Chrome per `CLAUDE.md`).

**Spec:** `docs/superpowers/specs/2026-09-14-ctm-properties-texture-authoring-design.md`

---

## Before you start

This repo has **no test runner** (no Jest/Vitest/Karma — confirmed in `CLAUDE.md`). Every task below substitutes `npm run lint`, and where relevant `npm run build`, for the "run the test" steps a normal TDD plan would have, plus a manual verification step using the browser console. `ProjectStore` already exposes `window.agg = this` in its constructor for exactly this purpose — use it.

Run `npm start` once at the beginning and leave it running in the background; it serves at `http://localhost:9000/desktop/` (or your configured LAN hostname) and auto-reloads on save.

---

### Task 1: `ProjectStore` — data model defaults, read getters, and `validateCtmProperties`

**Files:**
- Modify: `src/services/project-store.js`

- [ ] **Step 1: Add the two new arrays to the default project shape**

In the `project = { ... }` default shape (around line 21-28), add:

```js
  project = {
    pack_meta: { name: '', description: '', pack_format: 3, mc_version: '1.12.2' },
    rpack_order: [],
    external_rpack_dirs: [],
    vanilla_jar_name: null,
    path_remaps: {},
    assets: {},
    ctm_textures: [],
    ctm_properties: []
  };
```

- [ ] **Step 2: Add `ctmTextures`/`ctmProperties` getters**

These exist because a project file saved before this feature shipped will load via `_loadExistingProject()` (`project-controls.js`) with `ctm_textures`/`ctm_properties` both `undefined` — the default shape above only applies to a brand-new project. Add near the top of the class body, after the `project = {...}` field:

```js
  get ctmTextures() {
    return this.project.ctm_textures ?? [];
  }

  get ctmProperties() {
    return this.project.ctm_properties ?? [];
  }
```

- [ ] **Step 3: Add `validateCtmProperties`**

Add near the other pure-ish helper methods (e.g. below `labPBRCompanions`):

```js
  validateCtmProperties(entry) {
    const BLOCK_ID_RE = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/i;
    const METADATA_RANGE_RE = /^[0-9]+(-[0-9]+)?(,[0-9]+(-[0-9]+)?)*$/;
    const errors = [];

    if (!entry.matchBlocks?.length) {
      errors.push({ field: 'matchBlocks', message: 'matchBlocks is required and must be non-empty' });
    } else if (entry.matchBlocks.some(b => !BLOCK_ID_RE.test(b))) {
      errors.push({ field: 'matchBlocks', message: 'Each matchBlocks entry must look like modid:name' });
    }

    if (entry.connect === 'list' && !entry.connectBlocks?.length) {
      errors.push({ field: 'connectBlocks', message: 'connectBlocks is required and must be non-empty when connect is "list"' });
    } else if (entry.connectBlocks?.some(b => !BLOCK_ID_RE.test(b))) {
      errors.push({ field: 'connectBlocks', message: 'Each connectBlocks entry must look like modid:name' });
    }

    if (entry.connectMetadata && !METADATA_RANGE_RE.test(entry.connectMetadata)) {
      errors.push({ field: 'connectMetadata', message: 'connectMetadata must be a number, range (e.g. "0-3"), or comma-separated combination' });
    }

    if (entry.abuttingBlocks?.some(b => !BLOCK_ID_RE.test(b))) {
      errors.push({ field: 'abuttingBlocks', message: 'Each abuttingBlocks entry must look like modid:name' });
    }

    if (entry.abuttingMetadata && !METADATA_RANGE_RE.test(entry.abuttingMetadata)) {
      errors.push({ field: 'abuttingMetadata', message: 'abuttingMetadata must be a number, range (e.g. "0-3"), or comma-separated combination' });
    }

    if (entry.renderLayer !== undefined && entry.renderLayer !== null && entry.renderLayer !== '') {
      const rl = Number(entry.renderLayer);
      if (!Number.isInteger(rl) || rl < 0) {
        errors.push({ field: 'renderLayer', message: 'renderLayer must be a non-negative integer' });
      } else if (rl > 0 && entry.method !== 'ctm_compact') {
        errors.push({ field: 'renderLayer', message: 'renderLayer greater than 0 requires method "ctm_compact" (layering is not implemented for other methods)' });
      }
    }

    if (!entry.tiles?.trim()) {
      errors.push({ field: 'tiles', message: 'tiles is required' });
    }

    if (entry.weight !== undefined && entry.weight !== null && entry.weight !== '' && Number.isNaN(Number(entry.weight))) {
      errors.push({ field: 'weight', message: 'weight must be a number' });
    }

    return errors;
  }
```

- [ ] **Step 4: Lint**

Run: `npm run lint`
Expected: no new errors from `project-store.js`.

- [ ] **Step 5: Manual verification in the browser console**

With `npm start` running, open the app in Chrome, open devtools console:

```js
agg.validateCtmProperties({ matchBlocks: [], tiles: '' })
// expect: array with 'matchBlocks' and 'tiles' field errors

agg.validateCtmProperties({ matchBlocks: ['minecraft:stone'], connect: 'list', connectBlocks: [], tiles: '0-4' })
// expect: array with a 'connectBlocks' field error

agg.validateCtmProperties({ matchBlocks: ['minecraft:stone'], tiles: '0-4', renderLayer: 1, method: 'fixed' })
// expect: array with a 'renderLayer' field error (layering requires ctm_compact)

agg.validateCtmProperties({ matchBlocks: ['minecraft:stone'], tiles: '0-4', renderLayer: 1, method: 'ctm_compact' })
// expect: []

agg.project.ctm_textures = undefined
agg.ctmTextures
// expect: [] (not a throw)
```

- [ ] **Step 6: Commit**

```bash
git add src/services/project-store.js
git commit -m "Add CTM data model defaults, read getters, and validateCtmProperties"
```

---

### Task 2: `ProjectStore` — `ctm_textures` CRUD

**Files:**
- Modify: `src/services/project-store.js`

- [ ] **Step 1: Add `addCtmTexture`/`updateCtmTexture`/`removeCtmTexture`**

Add near `setAssetOverride`/`setPathRemap`:

```js
  addCtmTexture(entry) {
    const record = { id: crypto.randomUUID(), ...entry };
    (this.project.ctm_textures ??= []).push(record);
    this.project = { ...this.project };
    this.markDirty();
    return record;
  }

  updateCtmTexture(id, patch) {
    const list = this.project.ctm_textures ?? [];
    const idx = list.findIndex(t => t.id === id);
    if (idx === -1) return;
    list[idx] = { ...list[idx], ...patch };
    this.project = { ...this.project };
    this.markDirty();
  }

  removeCtmTexture(id) {
    this.project.ctm_textures = (this.project.ctm_textures ?? []).filter(t => t.id !== id);
    // Two arrays backfill independently — ctm_properties may still be
    // undefined even when ctm_textures is populated, so this guards on
    // its own rather than assuming removeCtmTexture's own backfill above
    // covers it.
    for (const p of this.project.ctm_properties ?? []) {
      if (p.textureRef === id) p.textureRef = null;
    }
    this.project = { ...this.project };
    this.markDirty();
  }
```

- [ ] **Step 2: Lint**

Run: `npm run lint`
Expected: no new errors.

- [ ] **Step 3: Manual verification in the browser console**

```js
agg.project.ctm_textures = undefined
agg.project.ctm_properties = undefined
const t = agg.addCtmTexture({ name: 'test', baseAssetKey: 'a:b', connectAssetKey: 'c:d' })
agg.ctmTextures
// expect: [{ id: ..., name: 'test', baseAssetKey: 'a:b', connectAssetKey: 'c:d' }]

agg.updateCtmTexture(t.id, { name: 'renamed' })
agg.ctmTextures[0].name
// expect: 'renamed'

// Cross-array guard check: ctm_properties still undefined here
agg.removeCtmTexture(t.id)
agg.ctmTextures
// expect: [] (no throw, even though ctm_properties was undefined during the cascade)
```

- [ ] **Step 4: Commit**

```bash
git add src/services/project-store.js
git commit -m "Add ctm_textures CRUD methods with textureRef cascade on delete"
```

---

### Task 3: `ProjectStore` — `ctm_properties` CRUD

**Files:**
- Modify: `src/services/project-store.js`

- [ ] **Step 1: Add `addCtmProperties`/`updateCtmProperties`/`removeCtmProperties`**

```js
  addCtmProperties(entry) {
    const record = { id: crypto.randomUUID(), ...entry };
    (this.project.ctm_properties ??= []).push(record);
    this.project = { ...this.project };
    this.markDirty();
    return record;
  }

  updateCtmProperties(id, patch) {
    const list = this.project.ctm_properties ?? [];
    const idx = list.findIndex(p => p.id === id);
    if (idx === -1) return;
    list[idx] = { ...list[idx], ...patch };
    this.project = { ...this.project };
    this.markDirty();
  }

  removeCtmProperties(id) {
    this.project.ctm_properties = (this.project.ctm_properties ?? []).filter(p => p.id !== id);
    this.project = { ...this.project };
    this.markDirty();
  }
```

- [ ] **Step 2: Lint**

Run: `npm run lint`

- [ ] **Step 3: Manual verification in the browser console**

```js
agg.project.ctm_properties = undefined
const p = agg.addCtmProperties({ name: 'stone-lava', matchBlocks: ['minecraft:stone'], method: 'ctm_compact', connect: '', connectBlocks: [], connectMetadata: '', abuttingBlocks: [], abuttingMetadata: '', renderLayer: 0, tiles: '0-4', weight: null, textureRef: null })
agg.ctmProperties.length
// expect: 1

agg.updateCtmProperties(p.id, { name: 'renamed' })
agg.ctmProperties[0].name
// expect: 'renamed'

agg.removeCtmProperties(p.id)
agg.ctmProperties
// expect: []
```

- [ ] **Step 4: Commit**

```bash
git add src/services/project-store.js
git commit -m "Add ctm_properties CRUD methods"
```

---

### Task 4: `ctm-combine` component (texture authoring)

**Files:**
- Create: `src/components/ctm-combine.js`
- Create: `src/components/ctm-combine.html`
- Create: `src/components/ctm-combine.css`

This component reads through `store.ctmTextures` (never `store.project.ctm_textures` directly) and resolves/loads texture bytes for the picked assets by mirroring `icon-editor.js`'s `_loadCurrentIcon`/`_loadFromSet` resolve pattern (`resolveAsset` → `rpackIndex`/`modIndex` → `RPackLoaderService.readTexture`/`JarScannerService.extractTexture`), simplified to a single diffuse layer per pick (no PBR companions needed here).

- [ ] **Step 1: Create `src/components/ctm-combine.js`**

```js
import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';
import { JarScannerService } from '../services/jar-scanner';
import { RPackLoaderService } from '../services/rpack-loader';

export class CtmCombine {
  store       = resolve(ProjectStore);
  _jarScanner = resolve(JarScannerService);
  _rpackLoader = resolve(RPackLoaderService);

  editingId       = null;
  name            = '';
  baseAssetKey    = null;
  connectAssetKey = null;
  baseUrl         = null;
  connectUrl      = null;

  constructor() {
    window.ctmCombine = this;  // for debugging
  }

  /**
   * Every known texture asset key, across all scanned mods. Sourced from
   * modIndex only, mirroring icon-nav.js's own asset tree — rpacks don't
   * introduce new asset keys, they only resolve where an already-known
   * key's bytes come from.
   */
  get knownAssetKeys() {
    const keys = new Set();
    for (const modData of this.store.modIndex.values()) {
      for (const path of modData.textures) {
        const key = this.store.assetKeyFromTexturePath(path);
        if (key) keys.add(key);
      }
    }
    return [...keys].sort();
  }

  async onBaseChange() {
    this.baseUrl = await this._loadPreviewUrl(this.baseUrl, this.baseAssetKey);
  }

  async onConnectChange() {
    this.connectUrl = await this._loadPreviewUrl(this.connectUrl, this.connectAssetKey);
  }

  async _loadPreviewUrl(previousUrl, key) {
    if (previousUrl) URL.revokeObjectURL(previousUrl);
    if (!key) return null;

    const [modid] = key.split(':');
    const result = this.store.resolveAsset(key);
    const candidates = this.store.assetKeyToTexturePathCandidates(key);
    let buffer = null;

    if (result.source === 'rpack' && result.packName && result.path) {
      const pack = this.store.rpackIndex.get(result.packName);
      if (pack) buffer = await this._rpackLoader.readTexture(pack, result.path);
    } else if (result.source === 'mod') {
      const modData = this.store.modIndex.get(modid);
      const basePath = modData && candidates.find(p => modData.textures.has(p));
      if (modData && basePath) buffer = await this._jarScanner.extractTexture(modData.jarHandle, basePath);
    }

    if (!buffer) return null;
    return URL.createObjectURL(new Blob([buffer], { type: 'image/png' }));
  }

  startNew() {
    this.editingId = null;
    this.name = '';
    this.baseAssetKey = null;
    this.connectAssetKey = null;
    if (this.baseUrl) URL.revokeObjectURL(this.baseUrl);
    if (this.connectUrl) URL.revokeObjectURL(this.connectUrl);
    this.baseUrl = null;
    this.connectUrl = null;
  }

  edit(entry) {
    this.editingId = entry.id;
    this.name = entry.name;
    this.baseAssetKey = entry.baseAssetKey;
    this.connectAssetKey = entry.connectAssetKey;
    void this.onBaseChange();
    void this.onConnectChange();
  }

  save() {
    if (!this.name.trim() || !this.baseAssetKey || !this.connectAssetKey) return;
    const entry = {
      name: this.name.trim(),
      baseAssetKey: this.baseAssetKey,
      connectAssetKey: this.connectAssetKey
    };
    if (this.editingId) {
      this.store.updateCtmTexture(this.editingId, entry);
    } else {
      this.store.addCtmTexture(entry);
    }
    this.startNew();
  }

  remove(id) {
    this.store.removeCtmTexture(id);
    if (this.editingId === id) this.startNew();
  }

  detached() {
    if (this.baseUrl) URL.revokeObjectURL(this.baseUrl);
    if (this.connectUrl) URL.revokeObjectURL(this.connectUrl);
  }
}
```

- [ ] **Step 2: Create `src/components/ctm-combine.html`**

```html
<div class="ctm-combine-root">
  <div class="ctm-combine-list">
    <div class="ctm-combine-list-header">Saved composites</div>
    <div if.bind="!store.ctmTextures.length" class="ctm-combine-empty">None yet</div>
    <div repeat.for="entry of store.ctmTextures" class="ctm-combine-list-item">
      <span class="ctm-combine-list-name">${entry.name}</span>
      <button click.trigger="edit(entry)" class="ctm-combine-action">Edit</button>
      <button click.trigger="remove(entry.id)" class="ctm-combine-action ctm-combine-action-danger">Delete</button>
    </div>
  </div>

  <div class="ctm-combine-form">
    <label class="ctm-combine-field">
      Name
      <input type="text" value.bind="name" class="ctm-combine-input">
    </label>

    <label class="ctm-combine-field">
      Base texture
      <select value.bind="baseAssetKey" change.trigger="onBaseChange()" class="ctm-combine-select">
        <option model.bind="null">— select —</option>
        <option repeat.for="key of knownAssetKeys" model.bind="key">${key}</option>
      </select>
    </label>

    <label class="ctm-combine-field">
      Connect texture
      <select value.bind="connectAssetKey" change.trigger="onConnectChange()" class="ctm-combine-select">
        <option model.bind="null">— select —</option>
        <option repeat.for="key of knownAssetKeys" model.bind="key">${key}</option>
      </select>
    </label>

    <div class="ctm-combine-preview">
      <img if.bind="connectUrl" src.bind="connectUrl" class="ctm-combine-preview-img ctm-combine-preview-connect">
      <img if.bind="baseUrl" src.bind="baseUrl" class="ctm-combine-preview-img ctm-combine-preview-base">
    </div>

    <div class="ctm-combine-form-actions">
      <button click.trigger="startNew()" class="ctm-combine-action">New</button>
      <button click.trigger="save()" disabled.bind="!name.trim() || !baseAssetKey || !connectAssetKey" class="ctm-combine-action ctm-combine-action-save">Save</button>
    </div>
  </div>
</div>
```

- [ ] **Step 3: Create `src/components/ctm-combine.css`**

```css
@reference "tailwindcss";

.ctm-combine-root {
  @apply flex gap-4 h-full;
}

.ctm-combine-list {
  @apply w-48 flex-shrink-0 overflow-auto border-r border-gray-700 pr-2;
}

.ctm-combine-list-header {
  @apply text-xs text-gray-400 uppercase mb-2;
}

.ctm-combine-empty {
  @apply text-xs text-gray-500;
}

.ctm-combine-list-item {
  @apply flex items-center justify-between gap-1 py-1 text-xs text-gray-200;
}

.ctm-combine-list-name {
  @apply truncate;
}

.ctm-combine-form {
  @apply flex-1 flex flex-col gap-3 overflow-auto;
}

.ctm-combine-field {
  @apply flex flex-col gap-1 text-xs text-gray-300;
}

.ctm-combine-input, .ctm-combine-select {
  @apply bg-gray-800 border border-gray-700 rounded px-2 py-1 text-gray-100 text-sm;
}

.ctm-combine-preview {
  @apply relative w-40 h-40 border border-gray-700 rounded overflow-hidden flex-shrink-0;
}

.ctm-combine-preview-img {
  @apply absolute inset-0 w-full h-full object-cover;
}

.ctm-combine-preview-base {
  clip-path: polygon(0 0, 100% 0, 0 100%);
}

.ctm-combine-form-actions {
  @apply flex gap-2;
}

.ctm-combine-action {
  @apply px-3 py-1 rounded text-xs bg-gray-800 text-gray-200 hover:bg-gray-700;
}

.ctm-combine-action-save {
  @apply bg-blue-700 hover:bg-blue-600;
}

.ctm-combine-action-danger {
  @apply text-red-400 hover:bg-red-900;
}
```

- [ ] **Step 4: Lint**

Run: `npm run lint`
Expected: no new errors. This component isn't reachable from the UI yet (that's Task 6), so this only checks syntax/style, not runtime behavior.

- [ ] **Step 5: Commit**

```bash
git add src/components/ctm-combine.js src/components/ctm-combine.html src/components/ctm-combine.css
git commit -m "Add ctm-combine texture-authoring component"
```

---

### Task 5: `ctm-properties` component (properties authoring)

**Files:**
- Create: `src/components/ctm-properties.js`
- Create: `src/components/ctm-properties.html`
- Create: `src/components/ctm-properties.css`

Array-typed fields (`matchBlocks`, `connectBlocks`, `abuttingBlocks`) are edited as newline-separated `<textarea>` text and parsed to arrays before validating/saving — a UI choice, not a data-model change; the stored `ctm_properties` entry always holds real arrays per the spec.

- [ ] **Step 1: Create `src/components/ctm-properties.js`**

```js
import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';

const METHOD_OPTIONS = ['ctm_compact', 'ctm', 'horizontal', 'vertical', 'top', 'fixed'];
const CONNECT_OPTIONS = ['', 'block', 'tile', 'material', 'list'];

function emptyForm() {
  return {
    name: '',
    method: 'ctm_compact',
    connect: '',
    connectMetadata: '',
    abuttingMetadata: '',
    renderLayer: 0,
    tiles: '',
    weight: null,
    textureRef: null
  };
}

export class CtmProperties {
  store = resolve(ProjectStore);

  methodOptions  = METHOD_OPTIONS;
  connectOptions = CONNECT_OPTIONS;

  activeList = 'custom';  // 'custom' | 'included'
  editingId  = null;
  form       = emptyForm();

  matchBlocksText    = '';
  connectBlocksText  = '';
  abuttingBlocksText = '';

  constructor() {
    window.ctmProperties = this;  // for debugging
  }

  get errors() {
    return this.store.validateCtmProperties(this._normalizedForm());
  }

  errorFor(field) {
    return this.errors.find(e => e.field === field)?.message ?? null;
  }

  setList(list) {
    this.activeList = list;
  }

  summaryFor(entry) {
    const count = entry.matchBlocks?.length ?? 0;
    return `${count} block${count === 1 ? '' : 's'} · ${entry.connect || 'connect=block'}`;
  }

  _splitLines(text) {
    return text.split('\n').map(s => s.trim()).filter(Boolean);
  }

  _normalizedForm() {
    return {
      ...this.form,
      matchBlocks: this._splitLines(this.matchBlocksText),
      connectBlocks: this._splitLines(this.connectBlocksText),
      abuttingBlocks: this._splitLines(this.abuttingBlocksText)
    };
  }

  startNew() {
    this.editingId = null;
    this.form = emptyForm();
    this.matchBlocksText = '';
    this.connectBlocksText = '';
    this.abuttingBlocksText = '';
  }

  edit(entry) {
    this.editingId = entry.id;
    this.form = { ...emptyForm(), ...entry };
    this.matchBlocksText = (entry.matchBlocks ?? []).join('\n');
    this.connectBlocksText = (entry.connectBlocks ?? []).join('\n');
    this.abuttingBlocksText = (entry.abuttingBlocks ?? []).join('\n');
  }

  save() {
    const normalized = this._normalizedForm();
    if (this.store.validateCtmProperties(normalized).length) return;
    if (this.editingId) {
      this.store.updateCtmProperties(this.editingId, normalized);
    } else {
      this.store.addCtmProperties(normalized);
    }
    this.startNew();
  }

  remove(id) {
    this.store.removeCtmProperties(id);
    if (this.editingId === id) this.startNew();
  }
}
```

- [ ] **Step 2: Create `src/components/ctm-properties.html`**

```html
<div class="ctm-props-root">
  <div class="ctm-props-tabs">
    <button click.trigger="setList('custom')" class="ctm-props-tab ${activeList === 'custom' ? 'ctm-props-tab-active' : ''}">Custom</button>
    <button click.trigger="setList('included')" class="ctm-props-tab ${activeList === 'included' ? 'ctm-props-tab-active' : ''}">Included</button>
  </div>

  <div if.bind="activeList === 'included'" class="ctm-props-placeholder">
    Coming soon — select properties files already present in a scanned resource pack.
  </div>

  <div if.bind="activeList === 'custom'" class="ctm-props-custom">
    <div class="ctm-props-list">
      <div if.bind="!store.ctmProperties.length" class="ctm-props-empty">None yet</div>
      <div repeat.for="entry of store.ctmProperties" class="ctm-props-list-item">
        <div class="ctm-props-list-name">${entry.name}</div>
        <div class="ctm-props-list-summary">${summaryFor(entry)}</div>
        <button click.trigger="edit(entry)" class="ctm-props-action">Edit</button>
        <button click.trigger="remove(entry.id)" class="ctm-props-action ctm-props-action-danger">Delete</button>
      </div>
    </div>

    <div class="ctm-props-form">
      <label class="ctm-props-field">
        Name
        <input type="text" value.bind="form.name" class="ctm-props-input">
      </label>

      <label class="ctm-props-field">
        matchBlocks (one per line)
        <textarea value.bind="matchBlocksText" class="ctm-props-textarea"></textarea>
        <span if.bind="errorFor('matchBlocks')" class="ctm-props-error">${errorFor('matchBlocks')}</span>
      </label>

      <label class="ctm-props-field">
        method
        <select value.bind="form.method" class="ctm-props-select">
          <option repeat.for="m of methodOptions" model.bind="m">${m}</option>
        </select>
      </label>

      <label class="ctm-props-field">
        connect
        <select value.bind="form.connect" class="ctm-props-select">
          <option repeat.for="c of connectOptions" model.bind="c">${c || '(none)'}</option>
        </select>
      </label>

      <label class="ctm-props-field">
        connectBlocks (one per line, required when connect = list)
        <textarea value.bind="connectBlocksText" class="ctm-props-textarea"></textarea>
        <span if.bind="errorFor('connectBlocks')" class="ctm-props-error">${errorFor('connectBlocks')}</span>
      </label>

      <label class="ctm-props-field">
        connectMetadata
        <input type="text" value.bind="form.connectMetadata" class="ctm-props-input" placeholder="e.g. 0-3">
        <span if.bind="errorFor('connectMetadata')" class="ctm-props-error">${errorFor('connectMetadata')}</span>
      </label>

      <label class="ctm-props-field">
        abuttingBlocks (one per line)
        <textarea value.bind="abuttingBlocksText" class="ctm-props-textarea"></textarea>
        <span if.bind="errorFor('abuttingBlocks')" class="ctm-props-error">${errorFor('abuttingBlocks')}</span>
      </label>

      <label class="ctm-props-field">
        abuttingMetadata
        <input type="text" value.bind="form.abuttingMetadata" class="ctm-props-input" placeholder="e.g. 0-3">
        <span if.bind="errorFor('abuttingMetadata')" class="ctm-props-error">${errorFor('abuttingMetadata')}</span>
      </label>

      <label class="ctm-props-field">
        renderLayer
        <input type="number" min="0" step="1" value.bind="form.renderLayer" class="ctm-props-input">
        <span if.bind="errorFor('renderLayer')" class="ctm-props-error">${errorFor('renderLayer')}</span>
      </label>

      <label class="ctm-props-field">
        tiles
        <input type="text" value.bind="form.tiles" class="ctm-props-input" placeholder="e.g. 0-4">
        <span if.bind="errorFor('tiles')" class="ctm-props-error">${errorFor('tiles')}</span>
      </label>

      <label class="ctm-props-field">
        weight
        <input type="number" step="any" value.bind="form.weight" class="ctm-props-input">
        <span if.bind="errorFor('weight')" class="ctm-props-error">${errorFor('weight')}</span>
      </label>

      <label class="ctm-props-field">
        textureRef
        <select value.bind="form.textureRef" class="ctm-props-select">
          <option model.bind="null">(none)</option>
          <option repeat.for="t of store.ctmTextures" model.bind="t.id">${t.name}</option>
        </select>
      </label>

      <div class="ctm-props-form-actions">
        <button click.trigger="startNew()" class="ctm-props-action">New</button>
        <button click.trigger="save()" disabled.bind="errors.length" class="ctm-props-action ctm-props-action-save">Save</button>
      </div>
    </div>
  </div>
</div>
```

- [ ] **Step 3: Create `src/components/ctm-properties.css`**

```css
@reference "tailwindcss";

.ctm-props-root {
  @apply flex flex-col h-full gap-2;
}

.ctm-props-tabs {
  @apply flex gap-1 border-b border-gray-700 pb-1;
}

.ctm-props-tab {
  @apply px-3 py-1 rounded text-xs text-gray-400 hover:text-gray-200 hover:bg-gray-800;
}

.ctm-props-tab-active {
  @apply bg-gray-700 text-gray-100;
}

.ctm-props-placeholder {
  @apply text-xs text-gray-500 p-4;
}

.ctm-props-custom {
  @apply flex gap-4 flex-1 overflow-hidden;
}

.ctm-props-list {
  @apply w-56 flex-shrink-0 overflow-auto border-r border-gray-700 pr-2;
}

.ctm-props-empty {
  @apply text-xs text-gray-500;
}

.ctm-props-list-item {
  @apply flex flex-col gap-0.5 py-1.5 border-b border-gray-800 text-xs;
}

.ctm-props-list-name {
  @apply text-gray-100 font-medium;
}

.ctm-props-list-summary {
  @apply text-gray-500;
}

.ctm-props-form {
  @apply flex-1 overflow-auto flex flex-col gap-3 pr-2;
}

.ctm-props-field {
  @apply flex flex-col gap-1 text-xs text-gray-300;
}

.ctm-props-input, .ctm-props-select, .ctm-props-textarea {
  @apply bg-gray-800 border border-gray-700 rounded px-2 py-1 text-gray-100 text-sm;
}

.ctm-props-textarea {
  @apply min-h-16 font-mono;
}

.ctm-props-error {
  @apply text-red-400 text-xs;
}

.ctm-props-form-actions {
  @apply flex gap-2 sticky bottom-0 bg-gray-900 pt-2;
}

.ctm-props-action {
  @apply px-3 py-1 rounded text-xs bg-gray-800 text-gray-200 hover:bg-gray-700;
}

.ctm-props-action-save {
  @apply bg-blue-700 hover:bg-blue-600;
}

.ctm-props-action-danger {
  @apply text-red-400 hover:bg-red-900;
}
```

- [ ] **Step 4: Lint**

Run: `npm run lint`
Expected: no new errors.

- [ ] **Step 5: Commit**

```bash
git add src/components/ctm-properties.js src/components/ctm-properties.html src/components/ctm-properties.css
git commit -m "Add ctm-properties authoring component"
```

---

### Task 6: Wire `ctm-combine`/`ctm-properties` into `icon-editor`'s tab bar

**Files:**
- Modify: `src/components/icon-editor.html`
- Modify: `src/components/icon-editor.css`

`icon-editor.js`'s `setView(view)` (line 105-108) only special-cases `'editor'`; every other value is just stored in `activeView`, so **no `.js` change is needed** — the two new tab values (`'ctmCombine'`, `'properties'`) work with the existing method as-is.

- [ ] **Step 1: Import the two new components in `icon-editor.html`**

At the very top of the file, before `<div class="editor-root">`:

```html
<import from="./ctm-combine">
<import from="./ctm-properties">
```

- [ ] **Step 2: Add the two new tab buttons**

Replace the existing `<div class="editor-tabs">...</div>` block (lines 7-11) with:

```html
<div class="editor-tabs">
  <button click.trigger="setView('preview')" class="editor-tab ${activeView === 'preview' ? 'editor-tab-active' : ''}">Preview</button>
  <button click.trigger="setView('editor')" class="editor-tab ${activeView === 'editor' ? 'editor-tab-active' : ''}">Editor</button>
  <button click.trigger="setView('config')" class="editor-tab ${activeView === 'config' ? 'editor-tab-active' : ''}">Config</button>
  <button click.trigger="setView('ctmCombine')" class="editor-tab ${activeView === 'ctmCombine' ? 'editor-tab-active' : ''}">CTM Combine</button>
  <button click.trigger="setView('properties')" class="editor-tab editor-tab-pin-right ${activeView === 'properties' ? 'editor-tab-active' : ''}">Properties</button>
</div>
```

- [ ] **Step 3: Add the two new tab bodies**

Immediately after the existing Config view block (`<div if.bind="activeView === 'config'" class="placeholder-view">Config — coming soon</div>`), before the closing `</div>` of `.editor-body`:

```html
<!-- CTM Combine view -->
<div if.bind="activeView === 'ctmCombine'" class="ctm-combine-view">
  <ctm-combine></ctm-combine>
</div>

<!-- Properties view -->
<div if.bind="activeView === 'properties'" class="ctm-properties-view">
  <ctm-properties></ctm-properties>
</div>
```

- [ ] **Step 4: Pin the Properties tab to the right in `icon-editor.css`**

Add after the existing `.editor-tab-active` rule:

```css
.editor-tab-pin-right {
  @apply ml-auto;
}
```

- [ ] **Step 5: Lint**

Run: `npm run lint`

- [ ] **Step 6: Build**

Run: `npm run build`
Expected: succeeds with no errors (confirms both new components resolve correctly via the `<import from="...">` convention).

- [ ] **Step 7: Manual verification in Chrome**

With `npm start` running:
1. Load a project (mods dir + resourcepacks dir), select any icon so `icon-editor` renders its tab bar.
2. Confirm five tabs now show: `Preview | Editor | Config | CTM Combine | Properties`, with `Properties` visually at the right edge of the tab bar.
3. Click `CTM Combine`: confirm the base/connect `<select>`s list known texture asset keys, picking both renders the two-image diagonal-split preview, and "Save" (after entering a name) adds an entry to the "Saved composites" list on the left.
4. Click `Properties` → `Custom`: confirm the form renders, that submitting with empty `matchBlocks`/`tiles` shows inline errors and keeps Save disabled, that a valid entry saves and appears in the list with a correct summary line, and that its `textureRef` dropdown offers the composite saved in step 3.
5. Click `Properties` → `Included`: confirm the placeholder text renders, no errors.
6. **Legacy-project check**: in the console, run `agg.project.ctm_textures = undefined; agg.project.ctm_properties = undefined;` to simulate a project file saved before this feature existed, then switch to `CTM Combine` and `Properties` tabs again — confirm both render their empty-list states without throwing, *before* touching any Add/Save button.
7. Reload the page, re-select directories, confirm both a saved composite and a saved properties entry survive (were persisted into `pack_project.json` via autosave/manual save).

- [ ] **Step 8: Commit**

```bash
git add src/components/icon-editor.html src/components/icon-editor.css
git commit -m "Wire CTM Combine and Properties tabs into icon-editor"
```

---

## Out of scope (per spec — do not implement here)

- "Included" properties list real implementation (scanning rpack `.properties` files)
- Pre-export pack completeness check
- `pack-builder.js`/export wiring (writing real `.properties`/PNG files into the built zip)
- Wiring the existing Preview-tab CTM grid (`CTM_COLUMNS`/`MAP_ROWS`) to any of this
- `matchTiles=` support
