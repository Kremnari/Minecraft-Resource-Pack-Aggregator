# CTM Properties & Texture Authoring — Design Spec

Date: 2026-09-14
Status: Approved (design), pending spec review

## Problem

The user is preparing a showcase resource pack to submit alongside upstream
contributions to `GTNewHorizons/Angelica` (forked as `Kremnari/Angelica`),
demonstrating three new Connected Textures Mod (CTM) properties-file features
built on Angelica's `com.prupe.mcpatcher.ctm` engine: `abuttingBlocks=`/
`abuttingMetadata=`, `connect=list`/`connectBlocks=`/`connectMetadata=`, and
`renderLayer=` multi-layer compositing. The engine-side reference material for
these features lives in `docs/angelica-ctm-extensions-spec.md`, currently
committed only on the `feature/comfyui-foundation` branch (added there in
commit `4a73fb1`) — not on `master`. This spec assumes that document as
background but does not merge it into `master`; that's a separate decision
for whenever the branches are reconciled.

`mc-rp-agg` currently has no support for CTM at all beyond a UI placeholder:
`icon-editor.js`'s "Preview" tab renders a 6-column (`standard`/`full`/
`empty`/`vert`/`horiz`/`corners`) × 3-row (`diffuse`/`normal`/`specular`) grid via
`CTM_COLUMNS`/`MAP_ROWS`, but every cell just shows an "add to texture"
overlay — there is no per-cell resolution logic, and nothing anywhere in
`src/` handles `.properties` file syntax, parsing, or generation. Building
the showcase pack currently means hand-authoring `.properties` files and
tile-sheet PNGs entirely outside this tool.

This spec adds authoring support for CTM `.properties` definitions and rough
visual texture previews inside `mc-rp-agg`, as a foundation for eventually
generating real showcase-pack output. It does not attempt full pack-builder
export in this pass — see Scope.

## Key constraint: block IDs vs. texture assets

`matchBlocks=`/`connectBlocks=`/`abuttingBlocks=` are Minecraft block
registry IDs (e.g. `minecraft:stone`). `mc-rp-agg`'s existing asset model is
keyed entirely by **texture file path** (`modid:<subfolder>/<relpath>`,
scanned from `textures/**` in jars/rpacks per `jar-scanner.js`) — the app has
no block-registry data at all (no blockstate scanning, no lang-file parsing).
There is no reliable way to derive one from the other.

Consequently, properties authoring and texture authoring are **decoupled,
independent pieces**, linked only by an optional reference field, never by
validation or required lookup:
- Properties fields that require block IDs (`matchBlocks`, `connectBlocks`,
  `abuttingBlocks`) are free-text, user-typed — the user knows the real
  registry IDs; the tool cannot look them up.
- Texture authoring works entirely in terms of known texture assets
  (`modid:subfolder/relpath` keys already present in `modIndex`/`rpackIndex`),
  independent of any properties entry.

## Scope (this spec)

In scope:
- `ProjectStore` data model additions: `project.ctm_textures` and
  `project.ctm_properties` arrays, plus CRUD methods following the existing
  `setAssetOverride`/`setPathRemap` mutate-then-`markDirty()` pattern
- Two new child components under `icon-editor`: `<ctm-combine>` (texture
  authoring) and `<ctm-properties>` (properties authoring), each with their
  own `.js`/`.html` — see "Why two new components" below
- `icon-editor`'s tab bar extended to `Preview | Editor | Config | CTM
  Combine | Properties`, with `Properties` pinned to the right side of the
  tab bar (`margin-left: auto` on that button)
- `CTM Combine` tab: base-texture + connect-texture pickers (from known
  scanned assets), CSS `clip-path`-masked two-`<img>` seam preview, save as
  a named `ctm_textures` entry
- `Properties` tab: "Custom" list (full CRUD + validated form) and
  "Included" list (visible section, deferred — see Out of scope)
- Field-level validation on Custom properties entries (see Data model)

Out of scope (deferred to future specs):
- "Included" list real implementation — selecting/importing `.properties`
  files that already ship inside a scanned resource pack
- Pre-export "pack completeness check" with warnings gating Build & Export
- `pack-builder.js`/export wiring — writing real `.properties` files and
  rasterized tile PNGs into the built zip. The intended eventual approach
  (confirmed with the user, deferred rather than rejected) is to rasterize
  the same base/connect masking used in the `CTM Combine` preview into a
  real canvas-rendered tile PNG at export time via `png-encoder.js`, rather
  than requiring hand-painted per-shape CTM art. Not built in this pass.
- Wiring the existing `icon-editor` Preview-tab CTM grid
  (`CTM_COLUMNS`/`MAP_ROWS`) to any of this — it remains a dead placeholder
  for now; unifying it with `ctm_properties`/`ctm_textures` is a separate
  future decision, not assumed here
- `matchTiles=` (the tile-name-keyed selector pool, independent of and
  equally fundamental to `matchBlocks=` in the engine) — deliberately
  deferred, not overlooked. Unlike `matchBlocks`, `matchTiles` keys off
  texture/tile names the app already knows via `modIndex`/`rpackIndex`, so
  it doesn't hit the block-ID/texture-asset coupling problem above; it's a
  reasonable, low-friction follow-up once `matchBlocks`-based entries are
  working

## Why two new components (not more `icon-editor.js`)

`icon-editor.js` is already 569 lines (pixel editor, layer handling, normal/
specular editing). Adding CTM Combine's picker/preview logic and Properties'
list/form/validation logic directly into it would make it substantially
harder to reason about and edit safely. Every other major UI concern in this
app (`mod-list`, `rpack-list`, `icon-nav`, `icon-selector`,
`icon-selector-panel`) is already its own top-level custom element; CTM
Combine and Properties follow that same convention as children rendered
inside `icon-editor`'s tab body, rather than growing the host file further.
`icon-editor.js` keeps owning `activeView`/tab-switching only; each new tab
delegates its actual content to its own component.

## Data model (`ProjectStore` / `pack_project.json`)

```js
project.ctm_textures = [
  { id, name, baseAssetKey, connectAssetKey }
]
project.ctm_properties = [
  {
    id, name,
    matchBlocks: [string],        // required, non-empty
    method: 'ctm_compact' | 'ctm' | 'horizontal' | 'vertical' | 'top' | 'fixed',
                                   // default 'ctm_compact'; this is the set of
                                   // classic MCPatcher methods this pass
                                   // recognizes — upstream has more (e.g.
                                   // random/repeat); adding them later is a
                                   // simple enum extension, not a redesign
    connect: '' | 'block' | 'tile' | 'material' | 'list',   // default ''
    connectBlocks: [string],      // required non-empty iff connect === 'list'
    connectMetadata: string,      // optional, e.g. "0-3"
    abuttingBlocks: [string],     // optional
    abuttingMetadata: string,     // optional, same range syntax as connectMetadata
    renderLayer: number,          // optional, default 0, non-negative integer
    tiles: string,                // raw tiles= value, e.g. "0-4" or "0 1b 2b 3b 4b"
    weight: number,               // optional
    textureRef: string | null     // → ctm_textures[].id, optional
  }
]
```

`ProjectStore` additions, mirroring `setAssetOverride`'s mutate/reassign/
`markDirty()` shape:

- `addCtmTexture(entry)` / `updateCtmTexture(id, patch)` / `removeCtmTexture(id)`
  — removing a `ctm_textures` entry cascades: any `ctm_properties` entry
  whose `textureRef` points at the removed id has that field set back to
  `null` (not blocked, not left dangling), consistent with `textureRef`
  being purely an optional illustrative reference, never a hard dependency.
  **The two arrays backfill independently** (a legacy project can have
  `ctm_textures` populated while `ctm_properties` is still `undefined`, e.g.
  the user added a composite but never a properties entry), so the cascade
  step guards `ctm_properties` on its own before scanning it — it does not
  rely on `ctm_properties` already being an array just because
  `removeCtmTexture`'s own target array (`ctm_textures`) is:
  ```js
  removeCtmTexture(id) {
    this.project.ctm_textures = (this.project.ctm_textures ?? []).filter(t => t.id !== id);
    for (const p of this.project.ctm_properties ?? []) {
      if (p.textureRef === id) p.textureRef = null;
    }
    this.project = { ...this.project };
    this.markDirty();
  }
  ```
- `addCtmProperties(entry)` / `updateCtmProperties(id, patch)` / `removeCtmProperties(id)`
- `validateCtmProperties(entry) -> { field: string, message: string }[]` —
  pure function, returns a list of field-tagged errors (empty = valid);
  `field` is the data-model property name the error applies to (e.g.
  `'matchBlocks'`, `'connectBlocks'`, `'renderLayer'`), letting the form
  route each message to the right input and letting the deferred
  completeness check reuse the same rules without duplicating them or
  re-deriving field association
- `ids` are generated client-side (`crypto.randomUUID()`), consistent with
  the ComfyUI foundation spec's `clientId` generation approach

Both arrays default to `[]` in `ProjectStore.project`'s existing default
shape (alongside `assets: {}` etc.) — but that default only governs a
brand-new, never-saved project. `project-controls.js`'s
`_loadExistingProject()` assigns `this.store.project = project` directly
from `JSON.parse()`'d `pack_project.json` content with no merge against the
default shape (`rpack-loader.js`'s `tryLoadProjectFile`), so **any project
file saved before this feature ships — including the user's actual
in-progress showcase pack — will load with `ctm_textures`/`ctm_properties`
both `undefined`**, not `[]`. This affects both writes and reads, so it's
closed in one place rather than at each call site:

- `ProjectStore` exposes two getters, `get ctmTextures()` and
  `get ctmProperties()`, each returning `this.project.ctm_textures ?? []` /
  `this.project.ctm_properties ?? []`. **Both new components read through
  these getters exclusively** — `ctm-combine.js`'s saved-composite list,
  `ctm-properties.js`'s Custom entry list, and the `textureRef` `<select>`'s
  options — never by binding to `store.project.ctm_textures`/`ctm_properties`
  directly. This closes the gap for simply *opening* either tab on a legacy
  project, before any write ever happens.
- All six CRUD methods guard array existence before mutating, following the
  same shape as the existing `setAssetOverride`/`setPathRemap` pattern
  (mutate, guard-backfill, reassign `this.project` for reactivity,
  `markDirty()`), e.g.:
  ```js
  addCtmTexture(entry) {
    (this.project.ctm_textures ??= []).push(entry);
    this.project = { ...this.project };
    this.markDirty();
  }
  ```
  and equivalently in `addCtmProperties`/`updateCtmTexture`/
  `updateCtmProperties`/`removeCtmTexture`/`removeCtmProperties`.

Together these backfill silently on first read or first write — no separate
load-time migration step in `_loadExistingProject()` is needed.

### Validation rules (`validateCtmProperties`)

- `matchBlocks` must be non-empty, and every entry must match
  `/^[a-z0-9_.-]+:[a-z0-9_./-]+$/i` (loose `modid:name` shape)
- if `connect === 'list'`, `connectBlocks` must be non-empty (mirrors the
  engine's own documented fallback-to-`connect=block` behavior on an empty
  list — this UI rejects that combination outright rather than letting a
  pack author accidentally ship it)
- `connectMetadata`/`abuttingMetadata`, if non-empty, must match
  `/^[0-9]+(-[0-9]+)?(,[0-9]+(-[0-9]+)?)*$/` (single values, ranges, or
  comma-separated combinations of either)
- `renderLayer`, if present, must be a non-negative integer; additionally,
  a `renderLayer` greater than `0` requires `method === 'ctm_compact'` —
  per the cited engine spec, layering ("Currently only implemented for
  `method=ctm_compact`/`compact`... other methods don't participate in
  layering yet") is meaningless for every other method, so accepting it
  there would validate a combination the engine silently ignores.
  `renderLayer: 0` (the default/floor) is valid with any `method`
- `tiles` must be non-empty (every supported `method` value needs it)
- `weight`, if present, must be numeric
- `abuttingBlocks` entries, if any, follow the same `modid:name` shape check
  as `matchBlocks`/`connectBlocks`

## Component architecture

### `components/ctm-combine.js` / `.html` (new)

Rendered inside `icon-editor`'s tab body when `activeView === 'ctmCombine'`.

- Two asset pickers (base, connect), populated from the same known-asset
  sources `icon-editor` already draws from (`store.modIndex`/
  `store.rpackIndex` via the existing resolution helpers) — independent of
  any `ctm_properties` entry's `matchBlocks`/`connectBlocks`
- Preview: two stacked `<img>` elements (blob URLs for the picked assets)
  with a CSS `clip-path: polygon(0 0, 100% 0, 0 100%)` on the top (base)
  image — a corner-to-corner diagonal split showing base in the upper-left
  triangle and connect in the lower-right — purely illustrative, no canvas/
  pixel work in this pass. Follows `icon-editor.js`'s existing
  `_toBlobUrl`/`_revokeUrls`/`detached()` convention: revoke the previous
  pair of blob URLs whenever the picked assets change, and on detach, to
  avoid a slow leak during a long editing session
- "Save" writes a `ctm_textures` entry via `store.addCtmTexture`/
  `updateCtmTexture`; a simple list of existing saved composites (name,
  small thumbnail preview), read via `store.ctmTextures`, is shown above the
  picker for re-selecting/editing one

### `components/ctm-properties.js` / `.html` (new)

Rendered inside `icon-editor`'s tab body when `activeView === 'properties'`.

- Two sub-lists, "Custom" and "Included", switchable via an inner toggle
  (not a full tab bar — this is a sub-view within the Properties tab)
- **Custom**: list of existing `ctm_properties` entries, read via
  `store.ctmProperties` (name + a short summary line, e.g. `matchBlocks`
  count / `connect` mode) plus an add/edit form covering every field in the
  data model above. Each `{ field, message }` returned by
  `validateCtmProperties` renders as an inline message under the input
  matching `field`; Save is disabled while the result array is non-empty.
  `textureRef` renders as a `<select>` populated from `store.ctmTextures`
  (by `name`), with a "none" option
- **Included**: static placeholder section (e.g. "Coming soon — select
  properties files already present in a scanned resource pack") with no
  backing data or logic; exists so the two-list structure is visible now
  even though only one side is functional

### `icon-editor.js` / `.html` changes

- `activeView` gains two new valid values: `'ctmCombine'`, `'properties'`
- Two new tab buttons added to the existing tab bar, `CTM Combine` between
  `Config` and `Properties`, `Properties` last with `margin-left: auto`
  (or an equivalent flex-spacer approach) to pin it to the right edge
- Two new conditional blocks in the tab body rendering `<ctm-combine>` /
  `<ctm-properties>` respectively when `activeView` matches — no props
  passed beyond what these components already pull from `ProjectStore`
  directly via `resolve()`, consistent with how `icon-editor` itself works
- No changes to the existing `Preview`/`Editor`/`Config` tab bodies or their
  logic

## Data flow

1. **Texture authoring**: user opens `CTM Combine`, picks base + connect
   assets from known scanned textures, sees the masked preview update live,
   saves → `ctm_textures` entry persisted, `markDirty()` triggers autosave
2. **Properties authoring**: user opens `Properties` → `Custom`, adds/edits
   an entry, typing block IDs directly; optionally picks a `textureRef` from
   already-saved `ctm_textures` entries for illustrative linkage; validation
   errors block save; on successful save, `ctm_properties` entry persisted,
   `markDirty()` triggers autosave
3. Neither flow touches `resolveAsset`, `pack-builder.js`, or any existing
   asset-override machinery — this is purely additive, new top-level project
   state with no interaction with the existing per-icon resolution pipeline

## Error handling

- Validation errors are inline, per-field, on the Custom properties form —
  never thrown/uncaught; Save is simply disabled while `validateCtmProperties`
  returns a non-empty list
- Missing/removed asset references in a `ctm_textures` entry (e.g. the
  backing mod jar or rpack was removed after the composite was saved) —
  the picker falls back to showing the stored key as plain text with a
  "texture not currently available" note, same spirit as how `icon-selector`
  already handles unresolved assets; does not delete the stored entry
- No new failure modes for `pack-builder.js`/export, since this pass does
  not touch it

## Alternatives considered

**Freeform `.properties`-syntax textarea instead of structured fields**
(Approach B during brainstorming). Rejected for this pass: the user
explicitly wants "ensure valid formatting," which structured fields give for
free per-field; a textarea would mean validating already-parsed text after
the fact, and loses easy structured operations (e.g. a sortable
`connectBlocks` list). Could still be added later as a raw-syntax import/
export convenience without conflicting with this data model.

**Single unified list bundling properties fields and texture references
inline** (rejected during brainstorming in favor of decoupling): would
reintroduce the block-ID/texture-asset coupling problem described above —
a properties entry doesn't need art to exist, and art doesn't need a
properties entry to exist.

**Cramming CTM Combine/Properties into `icon-editor.js` directly** instead
of new child components: rejected per "Why two new components" above — file
size/isolation concern, not a functional difference.

## Testing

No test runner exists in this repo (per CLAUDE.md — no Jest/Vitest/Karma).
Verification is `npm run lint`, `npm run build`, and manual exercise in
Chrome: create a `ctm_textures` composite, confirm the masked preview
renders and persists across a reload (re-selecting directories); create a
`ctm_properties` Custom entry covering each validation rule (empty
`matchBlocks`, `connect=list` with empty `connectBlocks`, malformed
metadata range, negative `renderLayer`) and confirm each is rejected with an
inline message; confirm a valid entry saves, appears in the Custom list, and
survives a reload from the project zip. Critically, also open a project zip
saved *before* this feature existed (no `ctm_textures`/`ctm_properties` keys
in its `pack_project.json`) and, **before touching any Add/Save button**,
open both the `CTM Combine` and `Properties` tabs and confirm their
(empty) lists and the `textureRef` `<select>` render without error — this
is the read-path case (`ctmTextures`/`ctmProperties` getters) and is the
scenario most likely to happen first in practice, distinct from and prior
to confirming that a subsequent `addCtmTexture`/`addCtmProperties` call
also backfills cleanly on write.
