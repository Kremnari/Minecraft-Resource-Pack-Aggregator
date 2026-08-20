import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';
import { FileSystemService } from '../services/file-system';
import { JarScannerService } from '../services/jar-scanner';
import { RPackLoaderService } from '../services/rpack-loader';

const CTM_COLUMNS = [
  { key: 'standard', label: 'Standard' },
  { key: 'full', label: 'Full (0)' },
  { key: 'empty', label: 'Empty (1)' },
  { key: 'vert', label: 'Vert (2)' },
  { key: 'horiz', label: 'Horiz (3)' },
  { key: 'corners', label: 'Corners (4)' },
];
const MAP_ROWS = [
  { key: 'diffuse', label: 'Diffuse' },
  { key: 'normal', label: 'Normal' },
  { key: 'specular', label: 'Specular' },
];

export class IconEditor {
  store        = resolve(ProjectStore);
  _fs          = resolve(FileSystemService);
  _jarScanner  = resolve(JarScannerService);
  _rpackLoader = resolve(RPackLoaderService);

  activeView = 'preview';
  ctmColumns = CTM_COLUMNS;
  mapRows = MAP_ROWS;

  // Blob URLs for the current icon's base/normal/specular textures.
  // Connected-texture (CTM) variants have no resolution logic yet, so
  // those cells always show the "add to texture" overlay for now.
  diffuseUrl  = null;
  normalUrl   = null;
  specularUrl = null;
  _loadTick   = 0;
  _loading    = false;
  _lastKey    = undefined;
  _lastTick   = undefined;

  // ── Editor view: simple pixel editor for the diffuse texture ────────
  // _nativeCanvas is an offscreen canvas at the texture's real resolution
  // — the source of truth for edits. editorCanvasEl (the visible <canvas>)
  // is redrawn from it, scaled to an integer zoom, after every stroke.
  editorCanvasEl     = null;
  editorTool         = 'pencil';  // 'pencil' | 'eraser' | 'eyedropper'
  editorColor        = '#ff0000';
  editorZoom         = 1;
  editorDirty        = false;
  _nativeCanvas      = null;
  _isPainting        = false;
  _editorLoadedFor   = null;  // diffuseUrl this._nativeCanvas was decoded from

  constructor() {
    window.iconEditor = this;  // for debugging
  }

  setView(view) {
    this.activeView = view;
    if (view === 'editor') void this._ensureEditorLoaded();
  }

  setTool(tool) {
    this.editorTool = tool;
  }

  /** (Re)decodes the current diffuse texture into the editable native canvas, unless already loaded. */
  async _ensureEditorLoaded() {
    if (this.activeView !== 'editor') return;
    if (!this.diffuseUrl) { this._nativeCanvas = null; return; }
    if (this._editorLoadedFor === this.diffuseUrl) return;
    this._editorLoadedFor = this.diffuseUrl;

    const blob = await (await fetch(this.diffuseUrl)).blob();
    const bitmap = await createImageBitmap(blob);

    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();

    this._nativeCanvas = canvas;
    this.editorZoom = Math.max(1, Math.min(32, Math.floor(512 / Math.max(canvas.width, canvas.height))));
    this.editorDirty = false;
    this._renderEditorCanvas();
  }

  _renderEditorCanvas() {
    const canvas = this.editorCanvasEl;
    if (!canvas || !this._nativeCanvas) return;

    const w = this._nativeCanvas.width * this.editorZoom;
    const h = this._nativeCanvas.height * this.editorZoom;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(this._nativeCanvas, 0, 0, w, h);
  }

  _eventToNativePixel(event) {
    const rect = this.editorCanvasEl.getBoundingClientRect();
    return {
      x: Math.floor((event.clientX - rect.left) / this.editorZoom),
      y: Math.floor((event.clientY - rect.top) / this.editorZoom),
    };
  }

  editorPointerDown(event) {
    if (!this._nativeCanvas) return;
    this._isPainting = true;
    this._paintOrPick(event);
  }

  editorPointerMove(event) {
    if (!this._isPainting) return;
    this._paintOrPick(event);
  }

  editorPointerUp() {
    this._isPainting = false;
  }

  _paintOrPick(event) {
    const { x, y } = this._eventToNativePixel(event);
    if (x < 0 || y < 0 || x >= this._nativeCanvas.width || y >= this._nativeCanvas.height) return;
    const ctx = this._nativeCanvas.getContext('2d');

    if (this.editorTool === 'eyedropper') {
      const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
      this.editorColor = `#${[r, g, b].map(c => c.toString(16).padStart(2, '0')).join('')}`;
      this.editorTool = 'pencil';
      this._isPainting = false;
      return;
    }

    if (this.editorTool === 'eraser') {
      ctx.clearRect(x, y, 1, 1);
    } else {
      ctx.fillStyle = this.editorColor;
      ctx.fillRect(x, y, 1, 1);
    }
    this.editorDirty = true;
    this._renderEditorCanvas();
  }

  /** Discards in-progress edits and reloads the native canvas from the last-saved source. */
  revertEditorChanges() {
    this._editorLoadedFor = null;
    void this._ensureEditorLoaded();
  }

  /** Writes the edited canvas as a PNG and marks it user-supplied, same convention as drag-and-drop uploads. */
  async saveEditorChanges() {
    if (!this._nativeCanvas || !this.store.outputPackHandle || !this.store.selectedAssetKey) return;
    const key = this.store.selectedAssetKey;
    const [modid] = key.split(':');
    const modData = this.store.modIndex.get(modid);
    const candidates = this.store.assetKeyToTexturePathCandidates(key);
    let destPath = candidates[0];
    if (modData) {
      const existing = candidates.find(p => modData.textures.has(p));
      if (existing) destPath = existing;
    }

    const blob = await new Promise(resolve => this._nativeCanvas.toBlob(resolve, 'image/png'));
    const buffer = await blob.arrayBuffer();
    await this._fs.writeFile(this.store.outputPackHandle, destPath, buffer);

    this.store.setAssetOverride(key, '!');
    // _loadCurrentIcon() re-resolves diffuseUrl to the freshly-saved file,
    // which (via its own finally block) re-syncs the editor canvas too.
    this._editorLoadedFor = null;
    await this._loadCurrentIcon();
  }

  /**
   * Side-effecting watcher called from the template with the current
   * asset key + atlasTick — reloads the preview textures when the
   * selected icon or its resolved source changes. Always returns true.
   */
  watchState(key, tick) {
    if ((key !== this._lastKey || tick !== this._lastTick) && !this._loading) {
      this._lastKey = key;
      this._lastTick = tick;
      void this._loadCurrentIcon();
    }
    return true;
  }

  cellUrl(rowKey, colKey, _tick = 0) {
    if (colKey !== 'standard') return null;
    if (rowKey === 'diffuse') return this.diffuseUrl;
    if (rowKey === 'normal') return this.normalUrl;
    if (rowKey === 'specular') return this.specularUrl;
    return null;
  }

  showAddOverlay(rowKey, colKey, _tick = 0) {
    if (rowKey === 'diffuse' && colKey === 'standard') return false;
    return !this.cellUrl(rowKey, colKey);
  }

  async _loadCurrentIcon() {
    this._loading = true;
    this._revokeUrls();
    this.diffuseUrl = this.normalUrl = this.specularUrl = null;

    const key = this.store.selectedAssetKey;
    try {
      if (!key) return;

      const [modid] = key.split(':');
      const result = this.store.resolveAsset(key);
      const candidates = this.store.assetKeyToTexturePathCandidates(key);

      if (result.source === 'rpack' && result.packName && result.path) {
        const pack = this.store.rpackIndex.get(result.packName);
        if (pack) {
          await this._loadFromSet(pack.textures, result.path, p => this._rpackLoader.readTexture(pack, p));
        }
      } else if (result.source === 'mod') {
        const modData = this.store.modIndex.get(modid);
        const basePath = modData && candidates.find(p => modData.textures.has(p));
        if (modData && basePath) {
          await this._loadFromSet(modData.textures, basePath, p => this._jarScanner.extractTexture(modData.jarHandle, p));
        }
      } else if (result.source === 'user' && this.store.outputPackHandle) {
        await this._loadUserSupplied(candidates);
      }
    } catch (e) {
      console.warn(`IconEditor: failed to load preview for ${key}`, e);
    } finally {
      this._loadTick++;
      this._loading = false;
      void this._ensureEditorLoaded();
    }
  }

  async _loadFromSet(textureSet, basePath, readTexture) {
    const pbr = this.store.labPBRCompanions(textureSet, basePath);
    const stem = basePath.slice(0, -'.png'.length);

    this.diffuseUrl = this._toBlobUrl(await readTexture(basePath));
    if (pbr.n) this.normalUrl = this._toBlobUrl(await readTexture(`${stem}_n.png`));
    if (pbr.s) this.specularUrl = this._toBlobUrl(await readTexture(`${stem}_s.png`));
  }

  async _loadUserSupplied(candidates) {
    for (const path of candidates) {
      let buffer;
      try {
        const fh = await this._fs.getFileHandleAtPath(this.store.outputPackHandle, path);
        buffer = await this._fs.readFile(fh);
      } catch {
        continue;
      }

      this.diffuseUrl = this._toBlobUrl(buffer);
      const stem = path.slice(0, -'.png'.length);

      try {
        const nFh = await this._fs.getFileHandleAtPath(this.store.outputPackHandle, `${stem}_n.png`);
        this.normalUrl = this._toBlobUrl(await this._fs.readFile(nFh));
      } catch { /* no user-supplied normal map */ }

      try {
        const sFh = await this._fs.getFileHandleAtPath(this.store.outputPackHandle, `${stem}_s.png`);
        this.specularUrl = this._toBlobUrl(await this._fs.readFile(sFh));
      } catch { /* no user-supplied specular map */ }

      return;
    }
  }

  _toBlobUrl(buffer) {
    return URL.createObjectURL(new Blob([buffer], { type: 'image/png' }));
  }

  _revokeUrls() {
    for (const url of [this.diffuseUrl, this.normalUrl, this.specularUrl]) {
      if (url) URL.revokeObjectURL(url);
    }
  }

  detached() {
    this._revokeUrls();
    this._nativeCanvas = null;
    this._isPainting = false;
  }
}
