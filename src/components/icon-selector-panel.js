import { resolve } from 'aurelia';
import JSON5 from 'json5';
import { ProjectStore } from '../services/project-store';
import { FileSystemService } from '../services/file-system';
import { JarScannerService } from '../services/jar-scanner';
import { RPackLoaderService } from '../services/rpack-loader';

export class IconSelectorPanel {
  store        = resolve(ProjectStore);
  _fs          = resolve(FileSystemService);
  _jarScanner  = resolve(JarScannerService);
  _rpackLoader = resolve(RPackLoaderService);

  // Blob URLs for previews: Map<source label, url>
  _previewUrls = new Map();
  _previewTick = 0;
  _currentKey  = null;
  clipboardMessage = '';
  _onIconSelected = null;

  // ── Hover preview popup (on the source thumbnails) ──────────────────
  hoveredLabel = null;
  hoverX = 0;
  hoverY = 0;
  _hoverTileRect = null;
  _imgDims = new Map();  // source label → { w, h } natural pixel size
  _imgDimsTick = 0;

  // ── Animated (.mcmeta) texture playback, popout preview only ────────
  // source label → { bitmap: ImageBitmap (full frame strip), frameW,
  // frameH, order: [{ index, time }] } — grid tiles / thumbnails keep
  // rendering the raw strip as a static <img>; only the enlarged hover
  // popout actually decodes and animates it.
  _animData = new Map();
  _animTick = 0;
  hoverCanvasEl = null;
  _animFrameHandle = null;
  _animStartTime = 0;

  constructor() {
    window.isp = this;
  }

  get key() { return this.store.selectedAssetKey; }

  get modid()    { return this.key?.split(':')[0] ?? ''; }
  get itemname() {
    const detail = this.key?.split(':').slice(1).join(':') ?? '';
    return detail.split('/').pop() ?? detail;
  }

  get currentResolution() {
    if (!this.key) return null;
    return this.store.resolveAsset(this.key);
  }

  get currentOverride() {
    return this.store.getAssetOverride(this.key) ?? null;
  }

  /** List of available source options for this texture */
  get sources() {
    if (!this.key) return [];
    const result = [];
    const addedPacks = new Set();

    // ModJar source
    const modData = this.store.modIndex.get(this.modid);
    if (modData) {
      const path = this._findModPath();
      if (path) result.push({ label: 'Mod JAR', value: '-', type: 'mod', path, pbr: this.store.labPBRCompanions(modData.textures, path) });
    }

    const orderedNames = this.store.project.rpack_order.filter(name => this.store.rpackIndex.has(name));
    const remainingNames = [...this.store.rpackIndex.keys()]
      .filter(name => !this.store.project.rpack_order.includes(name) && name !== this.store.outputPackHandle?.name)
      .sort((a, b) => a.localeCompare(b));

    for (const packName of [...orderedNames, ...remainingNames]) {
      if (addedPacks.has(packName)) continue;
      const pack = this.store.rpackIndex.get(packName);
      if (!pack) continue;
      const candidates = this.store.assetKeyToTexturePathCandidates(this.key);
      for (const path of candidates) {
        const remapped = this.store._applyRemap(packName, path);
        if (pack.textures.has(remapped)) {
          result.push({ label: packName, value: packName, type: 'rpack', path: remapped, pack, pbr: this.store.labPBRCompanions(pack.textures, remapped) });
          addedPacks.add(packName);
          break;
        }
      }
    }

    // User-supplied option
    result.push({ label: 'User-supplied (!)', value: '!', type: 'user' });

    return result;
  }

  isSourceSelected(src) {
    if (this.currentOverride === src.value) return true;
    if (this.currentOverride) return false;
    if (src.value === '-' && this.currentResolution.source === 'mod') return true;
    return this.currentResolution.source === 'rpack' && this.currentResolution.packName === src.value;
  }

  _findModPath() {
    const modData = this.store.modIndex.get(this.modid);
    if (!modData) return null;
    const candidates = this.store.assetKeyToTexturePathCandidates(this.key);
    return candidates.find(p => modData.textures.has(p)) ?? null;
  }

  getPreviewUrl(sourceLabel, _tick = 0) {
    return this._previewUrls.get(sourceLabel) ?? null;
  }

  // ── Hover preview popup ──────────────────────────────────────────────

  hoverEnter(src, event) {
    this.hoveredLabel = src.label;
    this._hoverTileRect = event.currentTarget.getBoundingClientRect();
    this._positionPopup(src.label);
    this._startAnimationIfNeeded(src.label);
  }

  hoverLeave() {
    this.hoveredLabel = null;
    this._hoverTileRect = null;
    this._stopAnimation();
  }

  isAnimated(label, _tick = 0) {
    return this._animData.has(label);
  }

  onHoverImgLoad(event, label) {
    const img = event.target;
    const prev = this._imgDims.get(label);
    if (prev && prev.w === img.naturalWidth && prev.h === img.naturalHeight) return;

    this._imgDims.set(label, { w: img.naturalWidth, h: img.naturalHeight });
    this._imgDims = new Map(this._imgDims);
    this._imgDimsTick++;

    if (this.hoveredLabel === label) this._positionPopup(label);
  }

  /** 400% zoom, clamped so neither dimension exceeds 1024px. */
  _scaledSize(natW, natH) {
    let w = natW * 4;
    let h = natH * 4;
    const max = Math.max(w, h);
    if (max > 512) {
      const factor = 512 / max;
      w *= factor;
      h *= factor;
    }
    return { w: Math.round(w), h: Math.round(h) };
  }

  getHoverPreviewSize(label, _tick = 0) {
    const anim = this._animData.get(label);
    if (anim) return this._scaledSize(anim.frameW, anim.frameH);
    const dims = this._imgDims.get(label);
    return this._scaledSize(dims?.w ?? 16, dims?.h ?? 16);
  }

  getHoverPreviewBoxStyle(label, _tick = 0) {
    if (!label) return '';
    const { w, h } = this.getHoverPreviewSize(label, _tick);
    return `width: ${w}px; height: ${h}px;`;
  }

  getHoverPreviewSizeLabel(label, _tick = 0) {
    const anim = this._animData.get(label);
    if (anim) return `${anim.frameW} × ${anim.frameH} px (${anim.order.length} frames)`;
    const dims = this._imgDims.get(label);
    if (!dims) return '…';
    return `${dims.w} × ${dims.h} px`;
  }

  // ── Animation playback (popout preview only) ─────────────────────────

  /** Reads a source's .mcmeta sidecar as raw bytes, or null if it has none. */
  async _readMcmetaBuffer(src) {
    try {
      if (src.type === 'mod') {
        const modData = this.store.modIndex.get(this.modid);
        if (!modData?.textures.has(`${src.path}.mcmeta`)) return null;
        return await this._jarScanner.extractTexture(modData.jarHandle, `${src.path}.mcmeta`);
      }
      if (src.type === 'rpack') {
        if (!src.pack.textures.has(`${src.path}.mcmeta`)) return null;
        return await this._rpackLoader.readTexture(src.pack, `${src.path}.mcmeta`);
      }
      if (src.type === 'user') {
        if (!this.store.outputPackHandle || !this.key) return null;
        for (const path of this.store.assetKeyToTexturePathCandidates(this.key)) {
          try {
            const fh = await this._fs.getFileHandleAtPath(this.store.outputPackHandle, `${path}.mcmeta`);
            return await this._fs.readFile(fh);
          } catch { /* try next candidate */ }
        }
      }
    } catch { /* no companion .mcmeta */ }
    return null;
  }

  /**
   * Parses a .mcmeta buffer. Some mods ship relaxed JSON (unquoted object
   * keys, trailing commas) that Minecraft's own lenient parser tolerates
   * but strict JSON doesn't — JSON5 is a superset of JSON so this handles
   * both without penalizing well-formed files.
   */
  _parseMcmetaJson(buffer) {
    return JSON5.parse(new TextDecoder().decode(buffer));
  }

  /** Decodes a source's frame strip + .mcmeta into playable animation data, keyed by label. */
  async _setupAnimation(label, blob, mcmetaBuffer) {
    let meta;
    try {
      meta = this._parseMcmetaJson(mcmetaBuffer)?.animation;
    } catch (e) {
      console.warn(`Panel: invalid .mcmeta for ${label}`, e);
    }
    if (!meta) { this._teardownAnimation(label); return; }

    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch (e) {
      console.warn(`Panel: failed to decode animated texture for ${label}`, e);
      this._teardownAnimation(label);
      return;
    }

    const frameW = meta.width ?? bitmap.width;
    const frameH = meta.height ?? frameW;
    const frameCount = Math.max(1, Math.floor(bitmap.height / frameH));
    const defaultTime = meta.frametime ?? 1;

    const order = Array.isArray(meta.frames) && meta.frames.length
      ? meta.frames.map(f => typeof f === 'number'
          ? { index: f, time: defaultTime }
          : { index: f.index, time: f.time ?? defaultTime })
      : Array.from({ length: frameCount }, (_, i) => ({ index: i, time: defaultTime }));

    const old = this._animData.get(label);
    if (old) old.bitmap.close();
    this._animData.set(label, { bitmap, frameW, frameH, order });
    this._animTick++;

    if (this.hoveredLabel === label) {
      this._positionPopup(label);
      this._startAnimationIfNeeded(label);
    }
  }

  _teardownAnimation(label) {
    const old = this._animData.get(label);
    if (!old) return;
    old.bitmap.close();
    this._animData.delete(label);
    this._animTick++;
  }

  _startAnimationIfNeeded(label) {
    this._stopAnimation();
    if (!this._animData.has(label)) return;

    this._animStartTime = performance.now();
    const loop = (now) => {
      if (this.hoveredLabel !== label || !this._animData.has(label)) return;
      this._drawAnimFrame(label, now);
      this._animFrameHandle = requestAnimationFrame(loop);
    };
    this._animFrameHandle = requestAnimationFrame(loop);
  }

  _stopAnimation() {
    if (this._animFrameHandle) {
      cancelAnimationFrame(this._animFrameHandle);
      this._animFrameHandle = null;
    }
  }

  /** 1 Minecraft tick = 50ms. Walks the frame order to find which frame `now` falls in. */
  _drawAnimFrame(label, now) {
    const canvas = this.hoverCanvasEl;
    const anim = this._animData.get(label);
    if (!canvas || !anim) return;

    const totalTicks = anim.order.reduce((sum, f) => sum + f.time, 0) || 1;
    let t = ((now - this._animStartTime) / 50) % totalTicks;
    let frame = anim.order[0];
    for (const f of anim.order) {
      if (t < f.time) { frame = f; break; }
      t -= f.time;
    }

    const { w, h } = this._scaledSize(anim.frameW, anim.frameH);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(
      anim.bitmap,
      0, frame.index * anim.frameH, anim.frameW, anim.frameH,
      0, 0, w, h
    );
  }

  _positionPopup(label) {
    const tileRect = this._hoverTileRect;
    if (!tileRect) return;

    const { w: imgW, h: imgH } = this.getHoverPreviewSize(label);
    const boxW = imgW + 24;   // padding
    const boxH = imgH + 70;   // padding + title/subtitle/footer chrome

    let left = tileRect.left + tileRect.width / 2 - boxW / 2;
    let top = tileRect.top - boxH - 10;
    if (top < 8) top = tileRect.bottom + 10;

    left = Math.max(8, Math.min(left, window.innerWidth - boxW - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - boxH - 8));

    this.hoverX = left;
    this.hoverY = top;
  }

  async attached() {
    this._onIconSelected = async (event) => {
      if (!event?.detail?.key) return;
      await this._loadPreviews(true);
    };
    window.addEventListener('icon-selected', this._onIconSelected);
    await this._loadPreviews();
  }

  async _loadPreviews(force = false) {
    if (!this.key) {
      this._currentKey = null;
      return;
    }
    if (!force && this.key === this._currentKey) return;

    // Revoke old
    for (const url of this._previewUrls.values()) URL.revokeObjectURL(url);
    this._previewUrls.clear();
    this._stopAnimation();
    for (const label of this._animData.keys()) this._teardownAnimation(label);
    this._currentKey = this.key;

    for (const src of this.sources) {
      try {
        let buffer = null;
        if (src.type === 'mod') {
          const modData = this.store.modIndex.get(this.modid);
          buffer = await this._jarScanner.extractTexture(modData.jarHandle, src.path);
        } else if (src.type === 'rpack') {
          buffer = await this._rpackLoader.readTexture(src.pack, src.path);
        } else if (src.type === 'user') {
          buffer = await this._readUserSuppliedTexture();
        }
        if (buffer) {
          const blob = new Blob([buffer], { type: 'image/png' });
          this._previewUrls.set(src.label, URL.createObjectURL(blob));

          const mcmetaBuffer = await this._readMcmetaBuffer(src);
          if (mcmetaBuffer) {
            await this._setupAnimation(src.label, blob, mcmetaBuffer);
          }
        }
      } catch (e) {
        console.warn(`Panel: failed to load preview for ${src.label}`, e);
      }
      // Trigger re-render (Aurelia won't know Map changed, or that a
      // call-binding like getPreviewUrl() should be re-evaluated)
      this._previewUrls = new Map(this._previewUrls);
      this._previewTick++;
    }

    if (this.hoveredLabel) this._startAnimationIfNeeded(this.hoveredLabel);
  }

  async _readUserSuppliedTexture() {
    if (!this.store.outputPackHandle || !this.key) return null;
    const candidates = this.store.assetKeyToTexturePathCandidates(this.key);
    for (const path of candidates) {
      try {
        const fh = await this._fs.getFileHandleAtPath(this.store.outputPackHandle, path);
        return await this._fs.readFile(fh);
      } catch {
        continue;
      }
    }
    return null;
  }

  selectSource(value) {
    this.store.setAssetOverride(this.key, value);
  }

  async copySelectedToClipboard() {
    if (!this.key || !navigator.clipboard?.write || !window.ClipboardItem) return;

    try {
      const buffer = await this._readCurrentTextureBuffer();
      if (!buffer) {
        this.clipboardMessage = 'No image available to copy';
        return;
      }

      const blob = new Blob([buffer], { type: 'image/png' });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      this.clipboardMessage = 'Copied image to clipboard';
    } catch (e) {
      console.warn('Clipboard copy failed', e);
      this.clipboardMessage = 'Clipboard copy failed';
    }
  }

  async pasteFromClipboard() {
    if (!this.key || !navigator.clipboard?.read) return;

    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imageType = item.types.find(type => type === 'image/png');
        if (!imageType) continue;
        const blob = await item.getType(imageType);
        await this._writeUserTexture(blob);
        this.clipboardMessage = 'Pasted image from clipboard';
        await this._loadPreviews();
        return;
      }
      this.clipboardMessage = 'Clipboard does not contain a PNG image';
    } catch (e) {
      console.warn('Clipboard paste failed', e);
      this.clipboardMessage = 'Clipboard paste failed';
    }
  }

  async _readCurrentTextureBuffer() {
    if (!this.key) return null;

    if (this.currentOverride === '!') {
      return await this._readUserSuppliedTexture();
    }

    if (this.currentOverride && this.currentOverride !== '-') {
      const pack = this.store.rpackIndex.get(this.currentOverride);
      if (!pack) return null;
      for (const path of this.store.assetKeyToTexturePathCandidates(this.key)) {
        const remapped = this.store._applyRemap(this.currentOverride, path);
        if (pack.textures.has(remapped)) {
          return await this._rpackLoader.readTexture(pack, remapped);
        }
      }
      return null;
    }

    if (this.currentResolution?.source === 'rpack' && this.currentResolution.packName && this.currentResolution.path) {
      const pack = this.store.rpackIndex.get(this.currentResolution.packName);
      if (pack) {
        return await this._rpackLoader.readTexture(pack, this.currentResolution.path);
      }
    }

    const modPath = this._findModPath();
    if (!modPath) return null;
    const modData = this.store.modIndex.get(this.modid);
    if (!modData) return null;
    return await this._jarScanner.extractTexture(modData.jarHandle, modPath);
  }

  close() {
    this.store.selectedAssetKey = null;
    this.clipboardMessage = '';
  }

  // ── Drop zone for user-supplied texture ───────────────────────────────

  isDragOver = false;

  dropZoneDragover(event) {
    event.preventDefault();
    this.isDragOver = true;
  }

  dropZoneDragleave() {
    this.isDragOver = false;
  }

  async dropZoneDrop(event) {
    event.preventDefault();
    this.isDragOver = false;
    const file = event.dataTransfer.files?.[0];
    if (!file || file.type !== 'image/png') return;
    await this._writeUserTexture(file);
  }

  async _writeUserTexture(file) {
    if (!this.store.outputPackHandle) return;
    const candidates = this.store.assetKeyToTexturePathCandidates(this.key);
    const path = this._findModPath() ?? candidates[0];
    const buffer = await file.arrayBuffer();
    await this._fs.writeFile(this.store.outputPackHandle, path, buffer);

    // Update preview
    const old = this._previewUrls.get('User-supplied (!)');
    if (old) URL.revokeObjectURL(old);
    const blob = new Blob([buffer], { type: 'image/png' });
    this._previewUrls.set('User-supplied (!)', URL.createObjectURL(blob));
    this._previewUrls = new Map(this._previewUrls);
    this._previewTick++;

    this.store.setAssetOverride(this.key, '!');
    this._currentKey = null;
    await this._loadPreviews();
  }

  detached() {
    if (this._onIconSelected) {
      window.removeEventListener('icon-selected', this._onIconSelected);
      this._onIconSelected = null;
    }
    for (const url of this._previewUrls.values()) URL.revokeObjectURL(url);
    this._previewUrls.clear();
    this._stopAnimation();
    for (const label of this._animData.keys()) this._teardownAnimation(label);
    this.hoveredLabel = null;
    this._hoverTileRect = null;
    this._imgDims.clear();
  }
}
