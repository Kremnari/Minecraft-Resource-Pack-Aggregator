import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';
import { FileSystemService } from '../services/file-system';
import { JarScannerService } from '../services/jar-scanner';
import { RPackLoaderService } from '../services/rpack-loader';
import { encodeExactPng } from '../services/png-encoder';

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

// LabPBR specular map, Green channel: named metal indices (230-237).
// https://shaderlabs.org/wiki/LabPBR_Material_Standard
const METAL_OPTIONS = [
  { value: 230, label: 'Iron' },
  { value: 231, label: 'Gold' },
  { value: 232, label: 'Aluminum' },
  { value: 233, label: 'Chrome' },
  { value: 234, label: 'Copper' },
  { value: 235, label: 'Lead' },
  { value: 236, label: 'Platinum' },
  { value: 237, label: 'Silver' },
];

export class IconEditor {
  store        = resolve(ProjectStore);
  _fs          = resolve(FileSystemService);
  _jarScanner  = resolve(JarScannerService);
  _rpackLoader = resolve(RPackLoaderService);

  activeView = 'preview';
  ctmColumns = CTM_COLUMNS;
  mapRows = MAP_ROWS;
  metalOptions = METAL_OPTIONS;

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

  // ── Editor view: pixel editor with per-layer tools ───────────────────
  // _nativeCanvas is an offscreen canvas at the texture's real resolution
  // for whichever layer is active — the source of truth for edits.
  // editorCanvasEl (the visible <canvas>) is redrawn from it, scaled to
  // an integer zoom, after every stroke. Only one layer's canvas is kept
  // decoded at a time; switching layers reloads (or blank-starts) it.
  editorLayer        = 'diffuse';  // 'diffuse' | 'normal' | 'specular'
  editorCanvasEl     = null;
  editorTool         = 'pencil';   // 'pencil' | 'eraser' | 'eyedropper' (eraser: diffuse only)
  editorColor        = '#ff0000';  // diffuse layer paint color
  editorZoom         = 1;
  editorDirty        = false;
  _nativeCanvas      = null;
  _isPainting        = false;
  _editorLoadedFor   = null;  // `${layer}:${url ?? 'blank'}` this._nativeCanvas was decoded from

  // Specular's own exact RGBA buffer (Uint8ClampedArray, w*h*4). Chrome's
  // canvas storage is premultiplied-alpha internally, which is lossy for
  // any pixel whose alpha isn't 255 (confirmed: only ~alpha/255 distinct
  // levels survive per channel through putImageData/toBlob) — bad enough
  // to silently swap the specular Green channel's discrete metal index
  // whenever a pixel also carries a custom emission value. _nativeCanvas
  // is kept in sync purely for on-screen display; this buffer (and the
  // exact PNG encoder) is the real source of truth for specular saves.
  _specPixels        = null;

  // Normal layer (labPBR _n): R/G = tangent-space X/Y tilt (-1..1, DirectX
  // top-down: G 0=up..255=down), B = ambient occlusion, A = POM depth.
  normalTiltX          = 0;
  normalTiltY           = 0;
  normalAO              = 255;
  normalHeightStrength  = 3;

  // Specular layer (labPBR _s): R = smoothness. G = F0 reflectance (0-229),
  // metal index (230-237), or 255 = use albedo as F0. B = porosity (0-64)
  // or subsurface scattering (65-255). A = emission (0-254), 255 = none.
  specSmoothness   = 0;
  specF0Mode       = 'dielectric';  // 'dielectric' | 'metal' | 'albedo'
  specF0Value      = 0;
  specMetal        = 230;
  specPorousMode   = 'porosity';    // 'porosity' | 'sss'
  specBlueValue    = 0;
  specEmission     = 255;

  constructor() {
    window.iconEditor = this;  // for debugging
  }

  setView(view) {
    this.activeView = view;
    if (view === 'editor') void this._ensureEditorLoaded();
  }

  setLayer(layer) {
    this.editorLayer = layer;
    this._editorLoadedFor = null;
    void this._ensureEditorLoaded();
  }

  setTool(tool) {
    this.editorTool = tool;
  }

  setSpecF0Mode(mode) {
    this.specF0Mode = mode;
  }

  setSpecPorousMode(mode) {
    this.specPorousMode = mode;
    this.specBlueValue = mode === 'sss' ? 65 : 0;
  }

  smoothnessPct() { return Math.round((this.specSmoothness / 255) * 100); }
  f0Pct() { return Math.round((this.specF0Value / 255) * 100); }
  porosityPct() { return Math.round((this.specBlueValue / 64) * 100); }
  sssPct() { return Math.round(((this.specBlueValue - 65) / (255 - 65)) * 100); }
  emissionPct() { return this.specEmission === 255 ? null : Math.round((this.specEmission / 254) * 100); }

  _currentLayerSourceUrl() {
    if (this.editorLayer === 'normal') return this.normalUrl;
    if (this.editorLayer === 'specular') return this.specularUrl;
    return this.diffuseUrl;
  }

  /** (Re)decodes the active layer's texture into the editable native canvas, unless already loaded. */
  async _ensureEditorLoaded() {
    if (this.activeView !== 'editor') return;
    const url = this._currentLayerSourceUrl();
    const cacheKey = `${this.editorLayer}:${url ?? 'blank'}`;
    if (this._editorLoadedFor === cacheKey) return;

    if (!url && (this.editorLayer === 'diffuse' || !this.diffuseUrl)) {
      this._nativeCanvas = null;
      return;
    }
    this._editorLoadedFor = cacheKey;

    let canvas;
    if (url) {
      const blob = await (await fetch(url)).blob();
      const bitmap = await createImageBitmap(blob);
      canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close();
    } else {
      // No _n/_s companion yet — start a blank one sized to the diffuse
      // texture, filled with the spec's neutral default for this layer.
      const diffBlob = await (await fetch(this.diffuseUrl)).blob();
      const diffBitmap = await createImageBitmap(diffBlob);
      canvas = document.createElement('canvas');
      canvas.width = diffBitmap.width;
      canvas.height = diffBitmap.height;
      diffBitmap.close();
      const ctx = canvas.getContext('2d');
      const [r, g, b] = this.editorLayer === 'normal' ? [128, 128, 255] : [0, 0, 0];
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    this._nativeCanvas = canvas;

    if (this.editorLayer === 'specular') {
      // Own exact buffer — see the field comment above for why. Loading
      // from an existing file still goes through canvas once here (a
      // known, narrower limitation: pre-existing emissive pixels in a
      // real file may already show minor drift on decode), but every
      // edit made from this point on (paint, eyedropper, save) is exact.
      const w = canvas.width, h = canvas.height;
      if (url) {
        this._specPixels = new Uint8ClampedArray(canvas.getContext('2d').getImageData(0, 0, w, h).data);
      } else {
        this._specPixels = new Uint8ClampedArray(w * h * 4);
        for (let i = 3; i < this._specPixels.length; i += 4) this._specPixels[i] = 255;
      }
    } else {
      this._specPixels = null;
    }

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
    const isSpecular = this.editorLayer === 'specular';

    if (this.editorTool === 'eyedropper') {
      const [r, g, b, a] = isSpecular ? this._readSpecPixel(x, y) : ctx.getImageData(x, y, 1, 1).data;
      this._applyEyedropped(r, g, b, a);
      this.editorTool = 'pencil';
      this._isPainting = false;
      return;
    }

    if (this.editorTool === 'eraser' && this.editorLayer === 'diffuse') {
      ctx.clearRect(x, y, 1, 1);
    } else if (isSpecular) {
      // Write into the exact buffer, not the (lossy at alpha != 255)
      // canvas — see the _specPixels field comment for why.
      const [r, g, b, a] = this._currentPaintRGBA();
      this._writeSpecPixel(x, y, r, g, b, a);
      const pixel = ctx.createImageData(1, 1);
      pixel.data.set([r, g, b, a]);
      ctx.putImageData(pixel, x, y);  // display only — may drift ±, cosmetic
    } else {
      // putImageData writes raw bytes directly — no alpha compositing, no
      // premultiply/unpremultiply rounding to worry about here since the
      // diffuse/normal layers only ever paint at alpha 255 (or 0 via the
      // eraser above), which round-trips through canvas exactly.
      const [r, g, b, a] = this._currentPaintRGBA();
      const pixel = ctx.createImageData(1, 1);
      pixel.data.set([r, g, b, a]);
      ctx.putImageData(pixel, x, y);
    }
    this.editorDirty = true;
    this._renderEditorCanvas();
  }

  _readSpecPixel(x, y) {
    const i = (y * this._nativeCanvas.width + x) * 4;
    return [this._specPixels[i], this._specPixels[i + 1], this._specPixels[i + 2], this._specPixels[i + 3]];
  }

  _writeSpecPixel(x, y, r, g, b, a) {
    const i = (y * this._nativeCanvas.width + x) * 4;
    this._specPixels[i] = r;
    this._specPixels[i + 1] = g;
    this._specPixels[i + 2] = b;
    this._specPixels[i + 3] = a;
  }

  _currentPaintRGBA() {
    if (this.editorLayer === 'diffuse') {
      const hex = this.editorColor.replace('#', '');
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return [r, g, b, 255];
    }
    if (this.editorLayer === 'normal') {
      const r = Math.round(128 + this.normalTiltX * 127);
      const g = Math.round(128 + this.normalTiltY * 127);
      return [r, g, Math.round(this.normalAO), 255];
    }
    // specular
    const g = this.specF0Mode === 'metal' ? this.specMetal
      : this.specF0Mode === 'albedo' ? 255
      : Math.min(229, Math.max(0, Math.round(this.specF0Value)));
    const b = this.specPorousMode === 'sss'
      ? Math.min(255, Math.max(65, Math.round(this.specBlueValue)))
      : Math.min(64, Math.max(0, Math.round(this.specBlueValue)));
    return [Math.round(this.specSmoothness), g, b, Math.round(this.specEmission)];
  }

  _applyEyedropped(r, g, b, a) {
    if (this.editorLayer === 'diffuse') {
      this.editorColor = `#${[r, g, b].map(c => c.toString(16).padStart(2, '0')).join('')}`;
      return;
    }
    if (this.editorLayer === 'normal') {
      this.normalTiltX = +(((r - 128) / 127).toFixed(2));
      this.normalTiltY = +(((g - 128) / 127).toFixed(2));
      this.normalAO = b;
      return;
    }
    // specular
    this.specSmoothness = r;
    if (g >= 230 && g <= 237) {
      this.specF0Mode = 'metal';
      this.specMetal = g;
    } else if (g === 255) {
      this.specF0Mode = 'albedo';
    } else {
      this.specF0Mode = 'dielectric';
      this.specF0Value = Math.min(229, g);
    }
    this.specPorousMode = b <= 64 ? 'porosity' : 'sss';
    this.specBlueValue = b;
    this.specEmission = a;
  }

  /**
   * Standard height→normal generation: Sobel edge detection over the
   * diffuse texture's luminance, tilting the surface away from rising
   * brightness. AO/height are left at neutral (no data generated).
   * Sign convention follows the spec's DirectX/top-down description
   * (R: 0=left..255=right, G: 0=up..255=down) — flip normalTiltX/Y and
   * regenerate, or just invert manually, if it renders inside-out.
   */
  async generateNormalFromHeight() {
    if (this.editorLayer !== 'normal' || !this._nativeCanvas || !this.diffuseUrl) return;

    const blob = await (await fetch(this.diffuseUrl)).blob();
    const bitmap = await createImageBitmap(blob);
    const w = this._nativeCanvas.width;
    const h = this._nativeCanvas.height;
    const src = document.createElement('canvas');
    src.width = bitmap.width;
    src.height = bitmap.height;
    src.getContext('2d').drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const srcData = src.getContext('2d').getImageData(0, 0, w, h).data;

    const height = (x, y) => {
      const cx = Math.min(w - 1, Math.max(0, x));
      const cy = Math.min(h - 1, Math.max(0, y));
      const i = (cy * w + cx) * 4;
      return (srcData[i] * 0.299 + srcData[i + 1] * 0.587 + srcData[i + 2] * 0.114) / 255;
    };

    const strength = this.normalHeightStrength;
    const outCtx = this._nativeCanvas.getContext('2d');
    const out = outCtx.createImageData(w, h);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const tl = height(x - 1, y - 1), t = height(x, y - 1), tr = height(x + 1, y - 1);
        const l = height(x - 1, y), r = height(x + 1, y);
        const bl = height(x - 1, y + 1), bo = height(x, y + 1), br = height(x + 1, y + 1);

        const gx = (tr + 2 * r + br) - (tl + 2 * l + bl);
        const gy = (bl + 2 * bo + br) - (tl + 2 * t + tr);

        let nx = -gx * strength;
        let ny = gy * strength;
        let nz = 1.0;
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= len; ny /= len; nz /= len;

        const i = (y * w + x) * 4;
        out.data[i] = Math.round((nx * 0.5 + 0.5) * 255);
        out.data[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        out.data[i + 2] = 255;  // AO: neutral (no occlusion data generated)
        out.data[i + 3] = 255;  // POM depth: neutral (no height data generated)
      }
    }

    outCtx.putImageData(out, 0, 0);
    this.editorDirty = true;
    this._renderEditorCanvas();
  }

  /** Discards in-progress edits and reloads the native canvas from the last-saved source. */
  revertEditorChanges() {
    this._editorLoadedFor = null;
    void this._ensureEditorLoaded();
  }

  /** Writes the edited canvas as a PNG. Normal/specular are only ever
   * resolved from the same source as the diffuse texture, so if the
   * diffuse isn't already user-supplied, promote it first (copy its
   * current bytes as-is) so the companion file we're about to write
   * actually gets picked up. */
  async saveEditorChanges() {
    if (!this._nativeCanvas || !this.store.outputPackHandle || !this.store.selectedAssetKey) return;
    const key = this.store.selectedAssetKey;
    const [modid] = key.split(':');
    const modData = this.store.modIndex.get(modid);
    const candidates = this.store.assetKeyToTexturePathCandidates(key);
    let basePath = candidates[0];
    if (modData) {
      const existing = candidates.find(p => modData.textures.has(p));
      if (existing) basePath = existing;
    }
    const stem = basePath.slice(0, -'.png'.length);
    const destPath = this.editorLayer === 'normal' ? `${stem}_n.png`
      : this.editorLayer === 'specular' ? `${stem}_s.png`
      : basePath;

    if (this.editorLayer !== 'diffuse' && this.store.getAssetOverride(key) !== '!' && this.diffuseUrl) {
      const diffBuffer = await (await fetch(this.diffuseUrl)).blob().then(b => b.arrayBuffer());
      await this._fs.writeFile(this.store.outputPackHandle, basePath, diffBuffer);
    }

    let buffer;
    if (this.editorLayer === 'specular') {
      // Exact encode from _specPixels — canvas.toBlob() would silently
      // corrupt any pixel whose alpha (emission) isn't 255.
      buffer = await encodeExactPng(this._nativeCanvas.width, this._nativeCanvas.height, this._specPixels);
    } else {
      const blob = await new Promise(resolve => this._nativeCanvas.toBlob(resolve, 'image/png'));
      buffer = await blob.arrayBuffer();
    }
    await this._fs.writeFile(this.store.outputPackHandle, destPath, buffer);

    this.store.setAssetOverride(key, '!');
    // _loadCurrentIcon() re-resolves diffuse/normal/specular urls to the
    // freshly-saved files, which (via its own finally block) re-syncs
    // the editor canvas for whichever layer is still active.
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
    this._specPixels = null;
    this._isPainting = false;
  }
}
