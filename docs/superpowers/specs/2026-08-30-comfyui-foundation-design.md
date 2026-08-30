# ComfyUI Foundation — Design Spec

Date: 2026-08-30
Status: Approved (design), pending spec review

## Problem

mc-rp-agg's user wants to eventually use a locally-running ComfyUI instance for
three texture-related features:

1. Generate replacement textures for icons with no rPack coverage
2. Upscale/enhance an existing texture via img2img
3. Style-transfer a whole curated pack through one workflow

None of these have concrete ComfyUI workflows built yet, and all three depend
on the same underlying capability: mc-rp-agg being able to talk to a ComfyUI
server, run a workflow, and get an image back. This spec covers only that
shared foundation — not any of the three features themselves.

## Constraint exception

CLAUDE.md and ARCHITECTURE.md currently state, as a hard project constraint:
"No fetch/HTTP requests — everything is local file I/O via File System Access
API" / "No HTTP requests, no CDN, no external APIs." This feature is an
explicit, deliberate exception to that constraint, agreed with the user
(2026-08-30 session) on the basis that the ComfyUI server is itself a local
service on the user's LAN, not a third-party/external API. CLAUDE.md and
ARCHITECTURE.md should be updated to carve out this exception explicitly when
this feature is implemented, rather than silently violating the documented
invariant.

## ComfyUI-side facts this design relies on

Verified directly against the user's ComfyUI install (`/workflows/ComfyUI`,
v0.33.0) during design discussion, not assumed from general knowledge:

- `POST /prompt` requires the `"prompt"` field to already be in **API format**
  — a flat `{node_id: {class_type, inputs}}` map — validated by
  `execution.validate_prompt()`. It does not accept the editor/graph format
  (`nodes`/`links`/`groups` keys) that ComfyUI's own "Save" writes to
  `user/default/workflows/*.json`. There is no server-side conversion between
  the two formats anywhere in ComfyUI's Python code (confirmed via grep —
  the only `nodes`/`links`→prompt conversion logic lives in the bundled
  frontend JS package). Workflows must be exported via ComfyUI's "Export
  (API)" option to be usable here.
- `GET /userdata/{file}` is a generic per-user blob-storage endpoint the
  ComfyUI *browser UI* uses for its own save/settings features — it is not an
  execution-related API and has no special relationship to `/prompt`. Not
  used by this design.
- No standard "load a workflow by reference, then supply parameters, then
  run" mechanism exists anywhere in core ComfyUI. Every `/prompt` call must
  be a complete, already-parameterized flat graph. The closest ecosystem
  convention for locating "which node to override" is renaming nodes in the
  ComfyUI editor and exporting with metadata included, which embeds
  `_meta.title` per node in the exported API JSON. This design adopts that
  convention.
- Custom server-side routes (a "bridge" approach) are a real, supported
  extension mechanism (`custom_nodes/comfyui-manager` registers routes via
  `@PromptServer.instance.routes.get/post`), but were explicitly rejected for
  this pass as unnecessary scope — see Alternatives Considered.

## Scope (this spec)

In scope:
- Configuring a ComfyUI server URL for the project
- Selecting a local folder of ComfyUI workflow exports (API format)
- Listing valid workflow files, rejecting/flagging non-API-format files
- Exposing a workflow's `_meta.title`-tagged node inputs as adjustable fields
- Uploading an image to ComfyUI when a param is image-typed
- Queuing a run, tracking progress via websocket, retrieving the output image
- Saving the output image to disk as a manual, standalone action
- Widening `.right-column-reserved` (currently `w-0` — zero-width, effectively
  hidden) so the new panel is actually visible
- Adding a save-file picker method to `FileSystemService` (none exists today
  — see Architecture)
- Updating CLAUDE.md and ARCHITECTURE.md to document the fetch/HTTP
  constraint exception described above

Out of scope (deferred to future specs):
- Wiring a ComfyUI result into `assets` overrides (`"!"` user-supplied) for
  the generate-for-unresolved flow
- Any batch/multi-icon execution (style-transfer-a-pack)
- Any img2img-specific UI (upscale-existing-texture flow)
- A ComfyUI-side custom node/bridge of any kind

## Architecture

### `services/comfyui-client.js` (new, `@singleton()`)

Pure ComfyUI HTTP/WS wrapper. Takes `serverUrl` as a per-call argument rather
than reading it from `ProjectStore`, so it has no dependency on project state
and can be tested/used standalone.

- `parseWorkflowFile(jsonText) -> promptJson` — parses and validates API
  format (object keyed by numeric-ish node ids, each with `class_type` +
  `inputs`); throws a descriptive error for editor-format input (presence of
  top-level `nodes`/`links` arrays) so callers can skip/flag such files
  rather than crash.
- `extractExposedParams(promptJson) -> ParamDescriptor[]` — scans nodes for
  `_meta.title`; for each titled node, produces one descriptor per **literal**
  input key on that node: `{ title, nodeId, inputKey, currentValue, type }`.
  ComfyUI API format encodes each input as either a literal value or a link
  — a 2-element `[sourceNodeId, outputIndex]` array wiring in another node's
  output. Inputs whose value is an array are **link inputs and are always
  skipped** — they are never exposed as adjustable params and are left
  untouched by `applyParams`. This matters concretely: a titled `KSampler`
  node typically has literal inputs (`seed`, `steps`, `cfg`, `sampler_name`)
  alongside link inputs (`model`, `positive`, `negative`, `latent_image`);
  only the former become fields. Type inference for the remaining literal
  inputs (concrete, no ambiguity): `type` is `'image'` only when
  `class_type === 'LoadImage'` and `inputKey === 'image'`; otherwise `type`
  is `'number'` when `typeof currentValue === 'number'`, else `'text'`
  (covers strings, booleans, and enum/combo values for this pass — no
  dedicated boolean/enum UI in v1). If two nodes share the same `_meta.title`
  (ComfyUI does not enforce uniqueness), only the first encountered (graph
  key order) is used; later duplicates are skipped with a
  `console.warn`, not merged or treated as an error.
- `applyParams(promptJson, paramValues) -> promptJson` — returns a deep copy
  with the given `{ "<title>.<inputKey>": value }` overrides applied.
  (Assumes titles never contain a literal `.` — harmless for v1 since titles
  are user-set ComfyUI editor labels the user fully controls.)
- `uploadImage(serverUrl, blob, filename) -> Promise<string>` — `POST
  /upload/image`, returns the server-assigned filename to reference in a
  param override.
- `queuePrompt(serverUrl, promptJson, clientId) -> Promise<string>` — `POST
  /prompt`, returns `prompt_id`.
- `watchProgress(serverUrl, clientId, onEvent) -> closeFn` — derives the `WS
  /ws?clientId=...` URL from `serverUrl` by swapping the `http(s)://` scheme
  for `ws(s)://` (e.g. `http://192.168.1.5:8188` →
  `ws://192.168.1.5:8188/ws?clientId=...`); `onEvent` receives
  progress/executed/error messages as ComfyUI sends them. `clientId` is
  generated by the panel (a random UUID via `crypto.randomUUID()`) once at
  component `attached()`, held in component-local state only — not
  persisted, not shared with any other session.
- `fetchOutputImage(serverUrl, filename, subfolder, type) -> Promise<Blob>` —
  `GET /view?...`.

### `ProjectStore` additions

Mirrors the existing `external_rpack_dirs` name-hint pattern (directory
handles never persist across reloads; only a name-hint string is saved so the
UI can prompt the user to re-select by name).

`server_url` must include an explicit `http://`/`https://` scheme (required
for the `watchProgress` http→ws scheme swap); not validated or normalized in
v1 — a bare `host:port` entry is undefined behavior.

Persisted (`project.comfyui`, written into `pack_project.json`):
```js
{
  server_url: '',
  workflow_dir_name: null,       // name-hint, re-prompted by name each session
  workflow_params: {}            // { "<workflow filename>.json": { "<title>.<inputKey>": value } }
}
```
`workflow_params` stores only values the user has explicitly changed from the
workflow's own defaults (sparse), keyed by title+input key so saved
adjustments survive re-exporting the workflow from ComfyUI as long as node
titles are unchanged.

Runtime-only (not persisted):
```js
comfyuiWorkflowDirHandle = null;
```

### `components/comfyui-panel.js` / `.html` (new)

`my-app.html` currently has `<div class="right-column-reserved"></div>` as a
plain empty div (unlike `mod-list`/`icon-nav`/etc., which are custom-element
hosts styled by tag name). `<comfyui-panel>` replaces that div as its own
host element, carrying the reserved-column layout role directly (i.e. the
`.right-column-reserved` CSS class/rules move onto `<comfyui-panel>` itself
rather than wrapping it in an extra div). As currently styled
(`my-app.css:90-92`, `flex-shrink-0 overflow-hidden w-0`) this slot renders
at **zero width**, i.e. effectively hidden — it is not merely empty.
Widening it is part of this spec's scope. A fixed width (e.g. matching
`mod-list`'s `19vw`) was considered and rejected during planning: `mod-list`
(`19vw`) + `.center-column` (`59vw`) already claim `78vw` of the row, leaving
only `22vw` non-fixed today, all of it currently absorbed by
`icon-selector-panel` (`flex-1`); carving a fixed slice out of that for
`comfyui-panel` would crush `icon-selector-panel` to a few percent of the
viewport. Instead, `comfyui-panel` uses `flex-1` (no fixed width), matching
`icon-selector-panel`'s own rule exactly, so the two of them split the same
`22vw` evenly. Contents:

- Server URL input (bound to `store.project.comfyui.server_url`,
  `markDirty()` on change)
- "Select Workflow Folder" button (via `FileSystemService`, same picker
  pattern as external rPack dirs) + a dropdown of files in that folder that
  pass `parseWorkflowFile`; files that fail are shown greyed out with a
  "not an API export" note rather than omitted silently
- The selected workflow's exposed params, rendered as: text input (`type:
  'text'`), number input (`type: 'number'`), or a drop-zone/file-picker
  (`type: 'image'`) that calls `uploadImage` on drop and stores the
  returned filename as the param value
- A "Run" button that calls `applyParams` → `queuePrompt`, then
  `watchProgress` to drive a progress indicator
- Result area: the output image (once `fetchOutputImage` resolves) plus a
  "Save to disk" button — proves the round-trip without touching pack assets
  or `assets` overrides. `FileSystemService` currently only exposes
  `pickDirectory(id, mode)` (`showDirectoryPicker`) and `pickFile(id,
  extensions)` (open-only, via `showOpenFilePicker`) — both take an explicit
  `id` first argument that the browser uses to remember the picker's
  last-used directory across calls; there is no save/write-target picker
  today. This spec adds `FileSystemService.pickSaveFile(id, suggestedName,
  extensions)`, matching that same `id`-first signature shape and wrapping
  `window.showSaveFilePicker()`; the panel writes the fetched blob to the
  resulting handle.

## Data flow

1. User sets server URL, picks workflow folder, selects a workflow file
2. Panel calls `parseWorkflowFile` + `extractExposedParams`, renders fields
   pre-filled with each field's current value overlaid with any saved
   `workflow_params` for that file
3. User edits fields (image fields trigger `uploadImage` immediately on
   drop/select); edits update `store.project.comfyui.workflow_params` and
   call `store.markDirty()`
4. On Run: `applyParams` builds the final prompt JSON, `queuePrompt` submits
   it, `watchProgress` streams status until an `executed` event names the
   output image
5. `fetchOutputImage` retrieves the bytes; panel displays them and enables
   "Save to disk"

## Error handling

- Non-API-format workflow files: skipped from the runnable list, shown
  greyed out with an inline reason, not a hard failure or thrown exception
  surfaced to the user
- Server unreachable / CORS not enabled on the ComfyUI instance: single
  error line near the server URL field, styled like `store.errorMessage`
  elsewhere in the app but held as panel-local component state (not written
  into the shared `store.errorMessage` field itself, which is read/rendered
  by `project-controls` — reusing it here would cause cross-panel error
  bleed), with the underlying fetch error message included
- Job failures reported by ComfyUI over the websocket: shown inline in the
  progress area; does not throw or crash the panel

## Alternatives considered

**Client-side editor→API format conversion in mc-rp-agg.** Rejected:
requires reimplementing ComfyUI frontend's `graphToPrompt` logic, including
resolving positional `widgets_values` against each node type's `INPUT_TYPES`
ordering fetched from `/object_info` — real, version-sensitive complexity for
no benefit over just exporting API format once per workflow.

**A ComfyUI-side custom node ("bridge") exposing a single
convert+parameterize+queue endpoint.** Rejected for this pass: still requires
writing the same graph-conversion logic (just relocated server-side), plus a
per-ComfyUI-install deployment dependency (the custom node file must exist in
every target instance's `custom_nodes/`). Confirmed technically viable
(`comfyui-manager` proves the route-registration mechanism exists) and could
be revisited later once workflows and the param-override convention have
stabilized, but is unjustified scope for the foundation piece.

## Testing

No test runner exists in this repo (per CLAUDE.md — no Jest/Vitest/Karma).
Verification is `npm run lint`, `npm run build`, and manual exercise in
Chrome against a running ComfyUI instance started with `--listen 0.0.0.0
--enable-cors-header`.
