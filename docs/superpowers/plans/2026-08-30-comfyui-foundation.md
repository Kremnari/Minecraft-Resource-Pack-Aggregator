# ComfyUI Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give mc-rp-agg the ability to talk to a locally-running ComfyUI server — configure it, browse a folder of API-format workflow exports, adjust a workflow's exposed params, run it, and save the resulting image to disk.

**Architecture:** A stateless `ComfyUIClient` service (parsing/param-extraction/param-application are pure functions; the rest are thin HTTP/WS wrappers) plus a new `<comfyui-panel>` component that fills the currently-unused (zero-width) right column of the app shell. `ProjectStore` gains a `comfyui` block mirroring the existing `external_rpack_dirs` name-hint pattern. This is explicitly foundation-only — no wiring into `assets` overrides, no batch execution, no ComfyUI-side custom code.

**Tech Stack:** Aurelia 2 (conventions-based DI, template binding), vanilla `fetch`/`WebSocket`/`FormData` (this is the first feature in the codebase to use them — see Task 11), File System Access API, Tailwind CSS.

**Spec:** `docs/superpowers/specs/2026-08-30-comfyui-foundation-design.md` — read it first; this plan implements it directly and does not re-derive its reasoning.

**No test runner exists in this repo** (per CLAUDE.md — no Jest/Vitest/Karma, do not introduce one). Verification throughout is `npm run lint`, and for pure logic, the **Vite dev server's on-demand module transform**: with `npm start` running, Chrome DevTools console can `await import('/src/services/comfyui-client.js')` and the file is transformed (including the `@singleton()` decorator, via `vite-plugin-babel`) exactly as it would be in the real app — this gives real, runnable verification without inventing test infrastructure. (Confirmed during planning: `@singleton()` class-decorator syntax throws a `SyntaxError` under plain `node`, since decorator transformation only happens through Vite's Babel pipeline — so pure-function verification steps below always go through the dev server, never bare `node`.)

---

### Task 1: `FileSystemService.pickSaveFile`

**Files:**
- Modify: `src/services/file-system.js`

- [ ] **Step 1: Add the method**

Add after the existing `pickFile` method (`src/services/file-system.js:52-62`):

```js
  /** Prompt user to pick a save target, optionally restricted to given extensions */
  async pickSaveFile(id, suggestedName, extensions = []) {
    return await window.showSaveFilePicker({
      id,
      suggestedName,
      types: extensions.length
        ? [{ description: extensions.join(', '), accept: { 'application/octet-stream': extensions } }]
        : undefined
    });
  }
```

This matches `pickDirectory`/`pickFile`'s existing `id`-first signature shape (the browser uses `id` to remember each picker's last-used directory independently).

- [ ] **Step 2: Lint**

Run: `npm run lint:js`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/services/file-system.js
git commit -m "Add FileSystemService.pickSaveFile for write-target selection"
```

---

### Task 2: `ProjectStore` — `comfyui` state

**Files:**
- Modify: `src/services/project-store.js`

- [ ] **Step 1: Add the persisted default and the runtime handle field**

In `src/services/project-store.js`, add `comfyuiWorkflowDirHandle = null;` next to the other directory-handle fields (near line 13, after `externalRPackHandles = [];`):

```js
  externalRPackHandles = [];
  vanillaJarHandle    = null;
  comfyuiWorkflowDirHandle = null;
```

Add a `comfyui` block to the default `project` shape (`src/services/project-store.js:21-28`):

```js
  project = {
    pack_meta: { name: '', description: '', pack_format: 3, mc_version: '1.12.2' },
    rpack_order: [],
    external_rpack_dirs: [],
    vanilla_jar_name: null,
    path_remaps: {},
    assets: {},
    comfyui: { server_url: '', workflow_dir_name: null, workflow_params: {} }
  };
```

**Important — back-compat note for whoever writes Task 6+:** loading an existing project (`project-controls.js:90`, `this.store.project = project`) is a wholesale replacement of the default above with whatever was parsed from an existing `pack_project.json`. A project file saved *before* this feature existed will have no `comfyui` key at all, so any code that reads it must not assume it exists — always go through `store.project.comfyui?.server_url ?? ''`-style optional chaining (matching the existing `path_remaps?.[packName] ?? {}` convention in `rpack-list.js:103`), and any code that *writes* into it must do `store.project.comfyui ??= { server_url: '', workflow_dir_name: null, workflow_params: {} }` first. This is called out again inline at the relevant steps below.

- [ ] **Step 2: Lint**

Run: `npm run lint:js`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/services/project-store.js
git commit -m "Add comfyui block to ProjectStore's default project shape"
```

---

### Task 3: `ComfyUIClient` — workflow parsing and param extraction

**Files:**
- Create: `src/services/comfyui-client.js`

This is the riskiest logic in the whole feature (link-input filtering was a real bug caught in spec review — see spec's "ComfyUI-side facts" section). Write it carefully and verify it concretely before moving on.

- [ ] **Step 1: Write the file (parsing + extraction only for now)**

```js
import { singleton } from 'aurelia';

const EDITOR_FORMAT_MARKERS = ['nodes', 'links', 'groups'];

@singleton()
export class ComfyUIClient {

  /**
   * Parses and validates a ComfyUI API-format workflow export (the flat
   * { node_id: { class_type, inputs } } shape ComfyUI's "Export (API)"
   * produces). Throws a descriptive Error for editor-format input (plain
   * "Save", which has top-level nodes/links/groups arrays instead) so
   * callers can skip/flag such files rather than crash.
   */
  parseWorkflowFile(jsonText) {
    let data;
    try {
      data = JSON.parse(jsonText);
    } catch (e) {
      throw new Error(`Not valid JSON: ${e.message}`);
    }

    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Not a ComfyUI API-format workflow (expected a JSON object)');
    }

    if (EDITOR_FORMAT_MARKERS.some(k => k in data)) {
      throw new Error('This is an editor-format workflow (has nodes/links/groups) — use ComfyUI’s "Export (API)" option, not "Save"');
    }

    for (const [nodeId, node] of Object.entries(data)) {
      if (!node || typeof node !== 'object' || typeof node.class_type !== 'string' || typeof node.inputs !== 'object') {
        throw new Error(`Not a ComfyUI API-format workflow (node "${nodeId}" is missing class_type/inputs)`);
      }
    }

    return data;
  }

  /**
   * Scans a parsed API-format prompt for _meta.title-tagged nodes and
   * returns one descriptor per LITERAL (non-link) input on each such node.
   * ComfyUI API format encodes each input as either a literal value or a
   * link — a 2-element [sourceNodeId, outputIndex] array wiring in another
   * node's output. Link inputs are never exposed here.
   */
  extractExposedParams(promptJson) {
    const params = [];
    const seenTitles = new Set();

    for (const [nodeId, node] of Object.entries(promptJson)) {
      const title = node._meta?.title;
      if (!title) continue;

      if (seenTitles.has(title)) {
        console.warn(`comfyui-client: duplicate node title "${title}" (node ${nodeId}) — skipped, only the first is exposed`);
        continue;
      }
      seenTitles.add(title);

      for (const [inputKey, value] of Object.entries(node.inputs)) {
        if (Array.isArray(value)) continue;  // link input — never exposed

        let type = 'text';
        if (node.class_type === 'LoadImage' && inputKey === 'image') {
          type = 'image';
        } else if (typeof value === 'number') {
          type = 'number';
        }

        params.push({ title, nodeId, inputKey, currentValue: value, type });
      }
    }

    return params;
  }
}
```

- [ ] **Step 2: Lint**

Run: `npm run lint:js`
Expected: no errors.

- [ ] **Step 3: Verify against a realistic fixture via the dev server**

Run: `npm start` (leave it running)

In Chrome, open the app's dev-server tab, open DevTools console, and paste:

```js
const { ComfyUIClient } = await import('/src/services/comfyui-client.js');
const client = new ComfyUIClient();

const fixture = {
  "3": {
    "class_type": "KSampler",
    "_meta": { "title": "Sampler" },
    "inputs": {
      "seed": 42, "steps": 20, "cfg": 7.5, "sampler_name": "euler",
      "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0]
    }
  },
  "6": {
    "class_type": "CLIPTextEncode",
    "_meta": { "title": "Positive Prompt" },
    "inputs": { "text": "a cat", "clip": ["4", 1] }
  },
  "10": {
    "class_type": "LoadImage",
    "_meta": { "title": "Source Image" },
    "inputs": { "image": "example.png", "upload": "image" }
  }
};

const parsed = client.parseWorkflowFile(JSON.stringify(fixture));
console.log(client.extractExposedParams(parsed));
```

Expected output: an array of 7 descriptors — `seed`(number), `steps`(number), `cfg`(number), `sampler_name`(text) from node 3 (its 4 link inputs `model`/`positive`/`negative`/`latent_image` must **not** appear); `text`(text) from node 6 (its `clip` link must **not** appear); `image`(**type: 'image'**) and `upload`(text) from node 10.

Also verify rejection of editor format:

```js
client.parseWorkflowFile(JSON.stringify({ nodes: [], links: [], groups: [] }));
// Expect: throws "This is an editor-format workflow..."
```

- [ ] **Step 4: Commit**

```bash
git add src/services/comfyui-client.js
git commit -m "Add ComfyUIClient.parseWorkflowFile and extractExposedParams"
```

---

### Task 4: `ComfyUIClient.applyParams`

**Files:**
- Modify: `src/services/comfyui-client.js`

- [ ] **Step 1: Add the method**

Add to the `ComfyUIClient` class, after `extractExposedParams`:

```js
  /**
   * Returns a deep copy of promptJson with paramValues
   * ({ "<title>.<inputKey>": value }) applied by title+inputKey. Link
   * inputs are never targets here (extractExposedParams never produces
   * keys for them), so this never overwrites a graph wire.
   */
  applyParams(promptJson, paramValues) {
    const copy = JSON.parse(JSON.stringify(promptJson));
    const titleToNodeId = new Map();
    for (const [nodeId, node] of Object.entries(copy)) {
      const title = node._meta?.title;
      if (title && !titleToNodeId.has(title)) titleToNodeId.set(title, nodeId);
    }

    for (const [key, value] of Object.entries(paramValues)) {
      const dot = key.indexOf('.');
      if (dot === -1) continue;
      const title = key.slice(0, dot);
      const inputKey = key.slice(dot + 1);
      const nodeId = titleToNodeId.get(title);
      if (nodeId === undefined) continue;
      copy[nodeId].inputs[inputKey] = value;
    }

    return copy;
  }
```

- [ ] **Step 2: Lint**

Run: `npm run lint:js`
Expected: no errors.

- [ ] **Step 3: Verify via the dev server**

Same console session as Task 3 (re-run the fixture/parse lines if the page reloaded), then:

```js
const overridden = client.applyParams(parsed, { 'Sampler.seed': 999, 'Positive Prompt.text': 'a dog' });
console.log(overridden['3'].inputs.seed);        // 999
console.log(overridden['6'].inputs.text);        // "a dog"
console.log(overridden['3'].inputs.model);       // ["4", 0] — untouched link
console.log(parsed['3'].inputs.seed);             // 42 — original untouched (deep copy)
```

- [ ] **Step 4: Commit**

```bash
git add src/services/comfyui-client.js
git commit -m "Add ComfyUIClient.applyParams"
```

---

### Task 5: `ComfyUIClient` — network methods

**Files:**
- Modify: `src/services/comfyui-client.js`

This is the point CLAUDE.md's "no fetch/HTTP" constraint is actually crossed — do Task 11 (the doc-exception update) before or immediately after this task; don't leave the constraint silently violated for multiple commits.

- [ ] **Step 1: Add the methods**

Add to the `ComfyUIClient` class:

```js
  async uploadImage(serverUrl, blob, filename) {
    const form = new FormData();
    form.append('image', blob, filename);
    const res = await fetch(`${serverUrl.replace(/\/$/, '')}/upload/image`, { method: 'POST', body: form });
    if (!res.ok) throw new Error(`Upload failed: HTTP ${res.status}`);
    const data = await res.json();
    return data.name;
  }

  async queuePrompt(serverUrl, promptJson, clientId) {
    const res = await fetch(`${serverUrl.replace(/\/$/, '')}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: promptJson, client_id: clientId })
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Queue failed: HTTP ${res.status} — ${body}`);
    }
    const data = await res.json();
    return data.prompt_id;
  }

  /** Opens a progress websocket. onEvent receives each parsed JSON message
   *  ComfyUI sends (status/progress/executed/etc). Returns a close() fn. */
  watchProgress(serverUrl, clientId, onEvent) {
    const wsUrl = serverUrl.replace(/^http/, 'ws').replace(/\/$/, '') + `/ws?clientId=${encodeURIComponent(clientId)}`;
    const ws = new WebSocket(wsUrl);
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;  // binary preview frames — ignored in v1
      try {
        onEvent(JSON.parse(ev.data));
      } catch {
        // ignore malformed frame
      }
    };
    ws.onerror = () => onEvent({ type: 'connection_error' });
    return () => ws.close();
  }

  async fetchOutputImage(serverUrl, filename, subfolder, type) {
    const params = new URLSearchParams({ filename, subfolder: subfolder ?? '', type: type ?? 'output' });
    const res = await fetch(`${serverUrl.replace(/\/$/, '')}/view?${params}`);
    if (!res.ok) throw new Error(`Fetch image failed: HTTP ${res.status}`);
    return await res.blob();
  }
```

- [ ] **Step 2: Lint**

Run: `npm run lint:js`
Expected: no errors. (If eslint flags `fetch`/`WebSocket`/`FormData` as undefined globals, check `eslint.config.mjs`'s `env`/`globals` — these are standard browser globals and should already be covered by the existing browser env config used elsewhere in the codebase; if not, that's a pre-existing gap to fix as part of this step, not a reason to suppress the lint rule.)

- [ ] **Step 3: Verify against the running ComfyUI instance**

Start ComfyUI with CORS enabled and listening on all interfaces (per the spec's Testing section):

```bash
cd /workflows/ComfyUI && ./venv/bin/python main.py --listen 0.0.0.0 --enable-cors-header
```

With `npm start` running and the app open in Chrome, DevTools console:

```js
const { ComfyUIClient } = await import('/src/services/comfyui-client.js');
const client = new ComfyUIClient();
const serverUrl = 'http://127.0.0.1:8188';  // or the LAN IP if testing cross-machine

const closeWs = client.watchProgress(serverUrl, crypto.randomUUID(), (ev) => console.log('ws event:', ev));
// Expected: at least a "status" event logs almost immediately, confirming the socket connected.
closeWs();
```

Queuing a real prompt requires an actual exported workflow from your ComfyUI instance — defer full round-trip verification to Task 9/10 once the panel exists; this step only needs to confirm the websocket connects and `fetch` isn't blocked by CORS.

- [ ] **Step 4: Commit**

```bash
git add src/services/comfyui-client.js
git commit -m "Add ComfyUIClient network methods (upload, queue, progress, fetch image)"
```

---

### Task 6: `<comfyui-panel>` skeleton — server URL, workflow folder, workflow list

**Files:**
- Create: `src/components/comfyui-panel.js`
- Create: `src/components/comfyui-panel.html`
- Create: `src/components/comfyui-panel.css`
- Modify: `src/my-app.html`
- Modify: `src/my-app.css`

- [ ] **Step 1: Write `comfyui-panel.js`**

```js
import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';
import { FileSystemService } from '../services/file-system';
import { ComfyUIClient } from '../services/comfyui-client';

export class ComfyuiPanel {
  store   = resolve(ProjectStore);
  _fs     = resolve(FileSystemService);
  _client = resolve(ComfyUIClient);

  workflowFiles = [];          // [{ name, promptJson, error }]
  selectedWorkflowName = null;
  errorMessage = '';

  get serverUrl() {
    return this.store.project.comfyui?.server_url ?? '';
  }

  set serverUrl(value) {
    this.store.project.comfyui ??= { server_url: '', workflow_dir_name: null, workflow_params: {} };
    this.store.project.comfyui.server_url = value;
    this.store.markDirty();
  }

  get workflowDirName() {
    return this.store.project.comfyui?.workflow_dir_name ?? null;
  }

  async pickWorkflowFolder() {
    this.errorMessage = '';
    try {
      const handle = await this._fs.pickDirectory('comfyui-workflows', 'read');
      this.store.comfyuiWorkflowDirHandle = handle;
      this.store.project.comfyui ??= { server_url: '', workflow_dir_name: null, workflow_params: {} };
      this.store.project.comfyui.workflow_dir_name = handle.name;
      this.store.markDirty();
      await this._loadWorkflowFiles();
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('Failed to pick ComfyUI workflow folder:', e);
        this.errorMessage = e.message;
      }
    }
  }

  async _loadWorkflowFiles() {
    const dir = this.store.comfyuiWorkflowDirHandle;
    if (!dir) return;

    const files = [];
    for await (const { path, handle } of this._fs.walkDirectory(dir)) {
      if (!path.endsWith('.json')) continue;
      const text = await this._fs.readText(handle);
      try {
        const promptJson = this._client.parseWorkflowFile(text);
        files.push({ name: path, promptJson, error: null });
      } catch (e) {
        files.push({ name: path, promptJson: null, error: e.message });
      }
    }
    this.workflowFiles = files.sort((a, b) => a.name.localeCompare(b.name));
  }

  selectWorkflow(name) {
    const entry = this.workflowFiles.find(w => w.name === name);
    if (!entry || entry.error) return;
    this.selectedWorkflowName = name;
  }
}
```

Note: on a fresh page load, `store.comfyuiWorkflowDirHandle` is always `null` (handles never survive reload, per CLAUDE.md) even if `workflow_dir_name` is set from a previously-saved project — the panel shows that name as a hint (see HTML below) but the user must click "Select Workflow Folder" again to re-grant access. No auto-reprompt flow is built here; that matches this being a v1 foundation piece, not scope creep to skip — flag it if a future spec wants it.

- [ ] **Step 2: Write `comfyui-panel.html`**

```html
<import from="./comfyui-panel.css">

<div class="comfyui-root">
  <div class="comfyui-header panel-title">ComfyUI</div>

  <div class="comfyui-field">
    <label class="comfyui-field-label">Server URL</label>
    <input type="text" value.bind="serverUrl" placeholder="http://192.168.1.x:8188" class="input-field comfyui-input">
  </div>

  <div class="comfyui-field">
    <button click.trigger="pickWorkflowFolder()" class="btn-comfyui-folder">Select Workflow Folder</button>
    <span if.bind="workflowDirName" class="comfyui-dir-hint">${workflowDirName}</span>
  </div>

  <div class="comfyui-field" if.bind="workflowFiles.length">
    <label class="comfyui-field-label">Workflow</label>
    <select value.bind="selectedWorkflowName" change.trigger="selectWorkflow(selectedWorkflowName)" class="input-field comfyui-input">
      <option value="" disabled>Select a workflow&hellip;</option>
      <option repeat.for="f of workflowFiles" model.bind="f.name" disabled.bind="!!f.error">
        ${f.name}${f.error ? ' (not an API export)' : ''}
      </option>
    </select>
  </div>

  <span if.bind="errorMessage" class="comfyui-error">${errorMessage}</span>
</div>
```

- [ ] **Step 3: Write `comfyui-panel.css`**

```css
@reference "tailwindcss";

.comfyui-root {
  @apply flex flex-col gap-3 p-3 h-full overflow-y-auto;
}

.comfyui-header {
  @apply mb-1;
}

.comfyui-field {
  @apply flex flex-col gap-1;
}

.comfyui-field-label {
  @apply text-xs text-gray-400;
}

.comfyui-input {
  @apply w-full;
}

.btn-comfyui-folder {
  @apply px-3 py-1.5 rounded bg-gray-700 hover:bg-gray-600 text-white text-xs self-start;
}

.comfyui-dir-hint {
  @apply text-[10px] text-gray-500 ml-2;
}

.comfyui-error {
  @apply text-red-400 text-xs;
}
```

- [ ] **Step 4: Wire into `my-app.html`**

In `src/my-app.html`, add the import alongside the others (near the top):

```html
<import from="./components/comfyui-panel">
```

Replace the reserved div (currently `<div class="right-column-reserved"></div>`) with:

```html
<comfyui-panel></comfyui-panel>
```

- [ ] **Step 5: Wire into `my-app.css`**

**Layout math check first:** `mod-list` is a fixed `19vw` and `.center-column` is a fixed `59vw` (`my-app.css:16-19,72-76`) — together that's `78vw` of the row already spoken for, leaving `22vw` for whatever isn't fixed-width. Today `icon-selector-panel` (`flex-1`) is the *only* non-fixed sibling in that row, so it currently gets the full `22vw` to itself. Giving `comfyui-panel` its own fixed `19vw` (as an earlier draft of this plan had it) would leave just `3vw` for `icon-selector-panel` — a real regression, since `icon-selector-panel` is an existing, always-mounted panel (its host renders unconditionally; only its inner content is `if.bind`-gated) used for texture-source comparison, drag-and-drop, and clipboard actions, not something safe to crush.

Instead, make `comfyui-panel` a `flex-1` sibling alongside `icon-selector-panel`, so the two of them **split the same `22vw` evenly** (~11vw each) rather than one taking a fixed slice out of the other's space. Remove the now-unused `.right-column-reserved` rule (lines 90-92) and add, alongside `icon-selector-panel`'s rule (line 34-36), following that exact pattern:

```css
comfyui-panel {
  @apply block flex-1 overflow-hidden border-l border-gray-700;
}
```

(No `width` — matching `icon-selector-panel`'s own rule exactly, `flex-1` on both means they divide the remaining space evenly, i.e. a 1:1 split. This is not the same ratio as `icon-nav`/`icon-selector` in `.center-lower`, which are `flex: 1`/`flex: 2` — a deliberate 1:2 split for a different pair of panels; don't copy that ratio here.)

- [ ] **Step 6: Lint and build**

Run: `npm run lint`
Expected: no errors.

Run: `npm run build`
Expected: succeeds.

- [ ] **Step 7: Manual verification in Chrome**

`npm start`, load a `.minecraft` folder as usual. Confirm: the right column is now visible (roughly half of the ~22vw previously given entirely to `icon-selector-panel`, now split evenly between it and `comfyui-panel`) showing "ComfyUI" with a Server URL field and "Select Workflow Folder" button (previously this space was invisible/zero-width), and confirm `icon-selector-panel` still has usable width — click an icon and check its source-comparison view isn't cramped. Type a URL into Server URL, reload the page — confirm project state round-trips normally (no crash) even though `comfyui` didn't exist on old saved projects (test this specifically if you have a `pack_project.json` predating this feature; if not, this is still worth a quick sanity check with a fresh project).

Click "Select Workflow Folder" and point it at a folder containing at least one ComfyUI **API-format** export (see spec — use ComfyUI's "Export (API)" menu option, not "Save") plus, if you have one handy, a plain-`Save`d editor-format file too. Confirm the dropdown lists the API-format file selectably and the editor-format file greyed out with "(not an API export)".

- [ ] **Step 8: Commit**

```bash
git add src/components/comfyui-panel.js src/components/comfyui-panel.html src/components/comfyui-panel.css src/my-app.html src/my-app.css
git commit -m "Add comfyui-panel skeleton: server URL, workflow folder picker, workflow list"
```

---

### Task 7: Exposed params — render and persist adjustments

**Files:**
- Modify: `src/components/comfyui-panel.js`
- Modify: `src/components/comfyui-panel.html`
- Modify: `src/components/comfyui-panel.css`

- [ ] **Step 1: Extend `comfyui-panel.js`**

Replace `selectWorkflow` and add the param-value helpers:

```js
  selectWorkflow(name) {
    const entry = this.workflowFiles.find(w => w.name === name);
    if (!entry || entry.error) return;
    this.selectedWorkflowName = name;

    const saved = this.store.project.comfyui?.workflow_params?.[name] ?? {};
    const params = this._client.extractExposedParams(entry.promptJson);
    for (const p of params) {
      const key = `${p.title}.${p.inputKey}`;
      p.value = key in saved ? saved[key] : p.currentValue;
    }
    this.exposedParams = params;
  }

  saveParamValue(p) {
    const name = this.selectedWorkflowName;
    this.store.project.comfyui ??= { server_url: '', workflow_dir_name: null, workflow_params: {} };
    this.store.project.comfyui.workflow_params[name] ??= {};
    this.store.project.comfyui.workflow_params[name][`${p.title}.${p.inputKey}`] = p.value;
    this.store.markDirty();
  }
```

Add the field declaration near the top of the class, alongside `workflowFiles`:

```js
  exposedParams = [];          // [{ title, nodeId, inputKey, currentValue, type, value }]
```

- [ ] **Step 2: Extend `comfyui-panel.html`**

Add after the workflow `<select>` block:

```html
  <div class="comfyui-params" if.bind="exposedParams.length">
    <div class="comfyui-param" repeat.for="p of exposedParams">
      <label class="comfyui-field-label">${p.title}: ${p.inputKey}</label>
      <input if.bind="p.type === 'text'" type="text" value.bind="p.value" change.trigger="saveParamValue(p)" class="input-field comfyui-input">
      <input if.bind="p.type === 'number'" type="number" value.bind="p.value" change.trigger="saveParamValue(p)" class="input-field comfyui-input">
    </div>
  </div>
```

(`type: 'image'` params are handled in Task 8 — they need a drop-zone, not a plain input.)

- [ ] **Step 3: Extend `comfyui-panel.css`**

```css
.comfyui-params {
  @apply flex flex-col gap-2 border-t border-gray-700 pt-2;
}

.comfyui-param {
  @apply flex flex-col gap-1;
}
```

- [ ] **Step 4: Lint and build**

Run: `npm run lint`
Run: `npm run build`
Expected: both succeed.

- [ ] **Step 5: Manual verification**

`npm start`, select a workflow with a titled node that has at least one text and one number literal input (e.g. the earlier fixture's "Sampler" node). Confirm fields render with the workflow's default values pre-filled, editing a value and reloading the page preserves it (it's saved into `workflow_params`), and picking a *different* workflow shows that workflow's own values (not bleeding over from the first).

- [ ] **Step 6: Commit**

```bash
git add src/components/comfyui-panel.js src/components/comfyui-panel.html src/components/comfyui-panel.css
git commit -m "Render and persist adjustable text/number params for the selected workflow"
```

---

### Task 8: Image-typed params — drop-zone and upload

**Files:**
- Modify: `src/components/comfyui-panel.js`
- Modify: `src/components/comfyui-panel.html`
- Modify: `src/components/comfyui-panel.css`

- [ ] **Step 1: Extend `comfyui-panel.js`**

Add drag-state and drop-handling, following the exact pattern already used in `icon-selector-panel.js:490-507`:

```js
  imageDragOverKey = null;   // `${title}.${inputKey}` of the field currently being dragged over

  paramDragover(event, p) {
    event.preventDefault();
    this.imageDragOverKey = `${p.title}.${p.inputKey}`;
  }

  paramDragleave() {
    this.imageDragOverKey = null;
  }

  async paramDrop(event, p) {
    event.preventDefault();
    this.imageDragOverKey = null;
    const file = event.dataTransfer.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;
    await this._uploadParamImage(p, file);
  }

  async _uploadParamImage(p, file) {
    const serverUrl = this.serverUrl;
    if (!serverUrl) {
      this.errorMessage = 'Set a Server URL before uploading an image.';
      return;
    }
    try {
      const uploadedName = await this._client.uploadImage(serverUrl, file, file.name);
      p.value = uploadedName;
      this.saveParamValue(p);
    } catch (e) {
      console.error('Failed to upload image to ComfyUI:', e);
      this.errorMessage = e.message;
    }
  }
```

- [ ] **Step 2: Extend `comfyui-panel.html`**

Replace the single-line comment placeholder from Task 7 with an actual drop-zone, added into the same `repeat.for="p of exposedParams"` block:

```html
      <div if.bind="p.type === 'image'"
        class="comfyui-dropzone ${imageDragOverKey === (p.title + '.' + p.inputKey) ? 'comfyui-dropzone-active' : ''}"
        dragover.trigger="paramDragover($event, p)"
        dragleave.trigger="paramDragleave()"
        drop.trigger="paramDrop($event, p)">
        <span if.bind="p.value">${p.value}</span>
        <span if.bind="!p.value">Drop an image here</span>
      </div>
```

- [ ] **Step 3: Extend `comfyui-panel.css`**

```css
.comfyui-dropzone {
  @apply border border-dashed border-gray-600 rounded p-3 text-xs text-gray-400 text-center;
}

.comfyui-dropzone-active {
  @apply border-blue-500 text-blue-300 bg-blue-950/30;
}
```

- [ ] **Step 4: Lint and build**

Run: `npm run lint`
Run: `npm run build`
Expected: both succeed.

- [ ] **Step 5: Manual verification against the running ComfyUI instance**

Start ComfyUI as in Task 5 (`--listen 0.0.0.0 --enable-cors-header`). In the app, select a workflow with an image-typed param (a titled `LoadImage` node), set the Server URL, and drag a PNG onto the drop-zone. Confirm the field shows the server-assigned filename after upload, and check ComfyUI's `input/` directory on disk to confirm the file actually landed there.

- [ ] **Step 6: Commit**

```bash
git add src/components/comfyui-panel.js src/components/comfyui-panel.html src/components/comfyui-panel.css
git commit -m "Add drop-zone upload for image-typed workflow params"
```

---

### Task 9: Run — queue and progress tracking

**Files:**
- Modify: `src/components/comfyui-panel.js`
- Modify: `src/components/comfyui-panel.html`
- Modify: `src/components/comfyui-panel.css`

- [ ] **Step 1: Extend `comfyui-panel.js`**

Add run state, the client-id lifecycle hook, and the run method:

```js
  _clientId = null;
  isRunning = false;
  progressText = '';
  _closeWs = null;
  outputImage = null;   // { filename, subfolder, type } once available

  attached() {
    this._clientId = crypto.randomUUID();
  }

  detached() {
    this._closeWs?.();
  }

  async run() {
    const entry = this.workflowFiles.find(w => w.name === this.selectedWorkflowName);
    if (!entry || !this.serverUrl) return;

    this.errorMessage = '';
    this.outputImage = null;
    this.isRunning = true;
    this.progressText = 'Queuing...';

    try {
      const paramValues = {};
      for (const p of this.exposedParams) paramValues[`${p.title}.${p.inputKey}`] = p.value;
      const finalPrompt = this._client.applyParams(entry.promptJson, paramValues);

      const promptId = await this._client.queuePrompt(this.serverUrl, finalPrompt, this._clientId);
      this.progressText = `Queued (${promptId})`;

      this._closeWs?.();
      this._closeWs = this._client.watchProgress(this.serverUrl, this._clientId, (ev) => this._onProgressEvent(ev, promptId));
    } catch (e) {
      console.error('ComfyUI run failed:', e);
      this.errorMessage = e.message;
      this.isRunning = false;
    }
  }

  _onProgressEvent(ev, promptId) {
    if (ev.type === 'connection_error') {
      this.errorMessage = 'Lost connection to ComfyUI websocket.';
      this.isRunning = false;
      return;
    }
    if (ev.type === 'status') {
      this.progressText = 'Connected, waiting for job...';
      return;
    }
    if (ev.type === 'progress' && ev.data) {
      this.progressText = `Running: ${ev.data.value}/${ev.data.max}`;
      return;
    }
    if (ev.type === 'executed' && ev.data?.prompt_id === promptId) {
      const images = ev.data.output?.images;
      if (images?.length) {
        this.outputImage = images[0];   // { filename, subfolder, type }
      }
      this.isRunning = false;
      this.progressText = 'Done';
      this._closeWs?.();
    }
    if (ev.type === 'execution_error' && ev.data?.prompt_id === promptId) {
      this.errorMessage = ev.data.exception_message ?? 'ComfyUI reported an execution error.';
      this.isRunning = false;
      this._closeWs?.();
    }
  }
```

Note on the exact `progress`/`executed`/`execution_error` websocket message shapes: these are the well-known ComfyUI message `type` values, but verify the exact `data` field names against real traffic in Step 3 below rather than trusting this without checking — adjust `_onProgressEvent` if the running instance's actual messages differ.

- [ ] **Step 2: Extend `comfyui-panel.html`**

Add after the params block:

```html
  <button click.trigger="run()" disabled.bind="isRunning || !selectedWorkflowName" class="btn-comfyui-run">
    ${isRunning ? 'Running…' : 'Run'}
  </button>
  <span if.bind="progressText" class="comfyui-progress">${progressText}</span>
```

- [ ] **Step 3: Extend `comfyui-panel.css`**

```css
.btn-comfyui-run {
  @apply px-3 py-1.5 rounded bg-emerald-700 hover:bg-emerald-600 text-white text-xs disabled:opacity-40 disabled:hover:bg-emerald-700;
}

.comfyui-progress {
  @apply text-xs text-gray-400;
}
```

- [ ] **Step 4: Lint and build**

Run: `npm run lint`
Run: `npm run build`
Expected: both succeed.

- [ ] **Step 5: Manual verification against the running ComfyUI instance**

With ComfyUI running (`--listen 0.0.0.0 --enable-cors-header`) and a real API-format workflow selected, click Run. Watch DevTools Network/console: confirm `POST /prompt` succeeds, the websocket receives `status` then `progress` events, and on completion `progressText` shows "Done" and `outputImage` is populated (check via `console.log` or a temporary breakpoint if it's not yet visually rendered — that's Task 10). If the actual message shapes differ from what Step 1 assumed, fix `_onProgressEvent` now, based on what you actually observe, before moving on.

- [ ] **Step 6: Commit**

```bash
git add src/components/comfyui-panel.js src/components/comfyui-panel.html src/components/comfyui-panel.css
git commit -m "Add Run action with queue + websocket progress tracking"
```

---

### Task 10: Result image — display and Save to disk

**Files:**
- Modify: `src/components/comfyui-panel.js`
- Modify: `src/components/comfyui-panel.html`
- Modify: `src/components/comfyui-panel.css`

- [ ] **Step 1: Extend `comfyui-panel.js`**

Add image-fetch-and-display plus save-to-disk:

```js
  outputImageUrl = null;   // object URL for <img src>

  async _onProgressEvent(ev, promptId) {
    // ... existing branches unchanged above this point ...
    if (ev.type === 'executed' && ev.data?.prompt_id === promptId) {
      const images = ev.data.output?.images;
      if (images?.length) {
        this.outputImage = images[0];
        try {
          await this._loadOutputImagePreview();
        } catch (e) {
          console.error('Failed to fetch ComfyUI output image:', e);
          this.errorMessage = e.message;
        }
      }
      this.isRunning = false;
      this.progressText = 'Done';
      this._closeWs?.();
    }
    // ... execution_error branch unchanged ...
  }

  async _loadOutputImagePreview() {
    if (this.outputImageUrl) URL.revokeObjectURL(this.outputImageUrl);
    const blob = await this._client.fetchOutputImage(
      this.serverUrl, this.outputImage.filename, this.outputImage.subfolder, this.outputImage.type
    );
    this.outputImageUrl = URL.createObjectURL(blob);
    this._outputBlob = blob;
  }

  async saveOutputToDisk() {
    if (!this._outputBlob) return;
    try {
      const handle = await this._fs.pickSaveFile('comfyui-output', this.outputImage.filename, ['.png']);
      const writable = await handle.createWritable();
      await writable.write(this._outputBlob);
      await writable.close();
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('Failed to save ComfyUI output:', e);
        this.errorMessage = e.message;
      }
    }
  }

  detached() {
    this._closeWs?.();
    if (this.outputImageUrl) URL.revokeObjectURL(this.outputImageUrl);
  }
```

(`_onProgressEvent` becomes `async` here since it now awaits `_loadOutputImagePreview`, wrapped in try/catch so a fetch failure — e.g. a 404 from ComfyUI — surfaces to `errorMessage` instead of an unhandled promise rejection that leaves the UI stuck showing "Done" with no image and no visible error. The `watchProgress` callback in `run()` doesn't need to change — it's fine to pass an async function as the `onEvent` callback. Note `detached()` is being redefined — merge this with the one added in Task 9 (both close the websocket; this version also revokes the object URL), don't leave two definitions.)

- [ ] **Step 2: Extend `comfyui-panel.html`**

Add after the Run button/progress line:

```html
  <div class="comfyui-result" if.bind="outputImageUrl">
    <img src.bind="outputImageUrl" class="comfyui-result-img" alt="ComfyUI output">
    <button click.trigger="saveOutputToDisk()" class="btn-comfyui-save">Save to disk</button>
  </div>
```

- [ ] **Step 3: Extend `comfyui-panel.css`**

```css
.comfyui-result {
  @apply flex flex-col gap-2 border-t border-gray-700 pt-2;
}

.comfyui-result-img {
  @apply w-full rounded border border-gray-700;

  image-rendering: pixelated;
}

.btn-comfyui-save {
  @apply px-3 py-1.5 rounded bg-gray-700 hover:bg-gray-600 text-white text-xs self-start;
}
```

- [ ] **Step 4: Lint and build**

Run: `npm run lint`
Run: `npm run build`
Expected: both succeed.

- [ ] **Step 5: Full manual end-to-end verification**

With ComfyUI running, do the entire flow start to finish in Chrome: set Server URL → pick workflow folder → select an API-format workflow → adjust a param or two → (if applicable) drop an image onto an image param → Run → watch progress text update → confirm the output image renders in the panel → click "Save to disk" → confirm the save-file picker appears and the PNG lands where chosen and opens correctly outside the app.

- [ ] **Step 6: Commit**

```bash
git add src/components/comfyui-panel.js src/components/comfyui-panel.html src/components/comfyui-panel.css
git commit -m "Display ComfyUI output image and add Save to disk"
```

---

### Task 11: Document the fetch/HTTP constraint exception

**Files:**
- Modify: `CLAUDE.md`
- Modify: `ARCHITECTURE.md`

This should land no later than the commit that introduces `fetch`/`WebSocket` usage (Task 5) — doing it here at the end is acceptable only if Tasks 1-10 are all landed in one sitting; if there's any gap where Task 5+ ships without this, move this task earlier.

- [ ] **Step 1: Update `CLAUDE.md`**

At `CLAUDE.md:54` (Tech Stack section), change:

```markdown
- **No fetch/HTTP requests** — everything is local file I/O via File System Access API
```
to:
```markdown
- **No fetch/HTTP requests, with one deliberate exception:** `ComfyUIClient` (`src/services/comfyui-client.js`) talks to a user-configured, locally-running ComfyUI server over `fetch`/`WebSocket` — agreed as an explicit carve-out (2026-08-30) on the basis that the target is a local LAN service, not a third-party/external API. Everything else remains local file I/O via File System Access API — see `docs/superpowers/specs/2026-08-30-comfyui-foundation-design.md`.
```

At `CLAUDE.md:281` (Known Constraints & Non-Goals), change:

```markdown
- No HTTP requests, no CDN, no external APIs
```
to:
```markdown
- No HTTP requests, no CDN, no external APIs — except `ComfyUIClient`'s deliberate, explicit exception for talking to a user's local ComfyUI server (see Tech Stack above)
```

- [ ] **Step 2: Update `ARCHITECTURE.md`**

At `ARCHITECTURE.md:533` (Notes for Claude Code), change:

```markdown
- Do not use `fetch` or `XMLHttpRequest`
```
to:
```markdown
- Do not use `fetch` or `XMLHttpRequest`, except inside `ComfyUIClient` (`src/services/comfyui-client.js`) — a deliberate, explicit exception for talking to a user-configured local ComfyUI server; see `docs/superpowers/specs/2026-08-30-comfyui-foundation-design.md`
```

- [ ] **Step 3: Lint**

Run: `npm run lint`
Expected: no errors (these are markdown files; lint only touches `src/**/*.{js,ts,css}`, so this step is really just a sanity check that nothing else broke — no markdown linter exists in this repo, don't add one).

- [ ] **Step 4: Commit**

```bash
git add CLAUDE.md ARCHITECTURE.md
git commit -m "Document the ComfyUIClient fetch/HTTP constraint exception"
```

---

### Task 12: Final full verification pass

**Files:** none (verification only)

- [ ] **Step 1: Full lint and build**

Run: `npm run lint`
Run: `npm run build`
Expected: both succeed cleanly.

- [ ] **Step 2: Re-run the full manual flow from Task 10, Step 5**

Confirm nothing regressed across the whole set of changes.

- [ ] **Step 3: Confirm the out-of-scope boundary held**

Re-read the spec's "Out of scope" list (`docs/superpowers/specs/2026-08-30-comfyui-foundation-design.md`) and confirm none of it crept in: no `assets`-override wiring, no batch execution, no ComfyUI-side custom node/bridge code.

- [ ] **Step 4: Final commit if anything was fixed during verification**

If Steps 1-3 required any fixes, commit them individually with descriptive messages following the pattern used throughout this plan (no squashing prior commits).
