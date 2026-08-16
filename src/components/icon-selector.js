import { resolve } from 'aurelia';
import JSON5 from 'json5';
import { ProjectStore } from '../services/project-store';
import { FileSystemService } from '../services/file-system';
import { JarScannerService } from '../services/jar-scanner';
import { RPackLoaderService } from '../services/rpack-loader';

export class IconSelector {
  store        = resolve(ProjectStore);
  _fs          = resolve(FileSystemService);
  _jarScanner  = resolve(JarScannerService);
  _rpackLoader = resolve(RPackLoaderService);

  // Map of assetKey → blob URL
  _blobUrls = new Map();
  _resolutionSignatures = new Map();
  _loadingKeys = new Map();
  _queuedKeys = new Map();
  _failedSignatures = new Map();
  _loadQueue = [];
  _activeLoadCount = 0;
  maxConcurrentLoads = 20;
  _loadSerial = new Map();
  _tileRefreshTick = 0;
  _tileRefreshQueued = false;

  // ── Hover preview popup ─────────────────────────────────────────────
  hoveredKey = null;
  hoverX = 0;
  hoverY = 0;
  _hoverTileRect = null;
  _imgDims = new Map();  // key → { w, h } natural pixel size
  _imgDimsTick = 0;

  // ── Animated (.mcmeta) texture playback, popout preview only ────────
  // asset key → { bitmap, frameW, frameH, order: [{ index, time }] } —
  // the grid tiles keep rendering the raw strip as a static <img>; only
  // the enlarged hover popout actually decodes and animates it.
  _animData = new Map();
  _animTick = 0;
  hoverCanvasEl = null;
  _animFrameHandle = null;
  _animStartTime = 0;

  searchQuery = '';

  constructor() {
    window.i_sel = this;  // for debugging
    this._syncTileLoadStatus();
  }

  /** All keys in the current mod/folder, before the name filter is applied. */
  get folderKeys() {
    const modid = this.store.selectedModId;
    if (!modid) return [];

    const modData = this.store.modIndex.get(modid);
    if (!modData) return [];

    const folder = this.store.selectedNavPath;
    if (!folder) return [];

    const keys = [];
    for (const path of modData.textures) {
      const parent = path.slice(0, path.lastIndexOf('/'));
      if (parent !== folder) continue;
      const key = this.store.assetKeyFromTexturePath(path);
      if (key) keys.push(key);
    }
    return keys.sort();
  }

  get visibleKeys() {
    const keys = this.folderKeys;
    const query = this.searchQuery.trim().toLowerCase();
    if (!query) return keys;
    return keys.filter(key => this.getLabel(key).toLowerCase().includes(query));
  }

  clearSearch() {
    this.searchQuery = '';
  }

  getLabel(key) {
    const detail = key.split(':').slice(1).join(':');
    const leaf = detail.split('/').pop() ?? detail;
    return leaf || detail;
  }

  getResolutionState(key) {
    const override = this.store.getAssetOverride(key);
    if (override === '!') return 'user-supplied';
    if (override === '-') return 'reverted';
    if (override)         return 'user-selected';

    const result = this.store.resolveAsset(key);
    if (result.source === 'rpack') return 'auto-included';
    return 'unresolved';
  }

  getStateLabel(key) {
    const state = this.getResolutionState(key);
    const override = this.store.getAssetOverride(key);
    switch (state) {
      case 'user-supplied': return '!';
      case 'reverted':      return 'jar';
      case 'user-selected': return override;
      case 'auto-included': return this.store.resolveAsset(key).packName ?? '?';
      case 'unresolved':    return '—';
    }
  }

  stateBadgeClass(key) {
    switch (this.getResolutionState(key)) {
      case 'user-supplied': return 'bg-purple-700 text-purple-100';
      case 'reverted':      return 'bg-gray-600 text-gray-300';
      case 'user-selected': return 'bg-blue-700 text-blue-100';
      case 'auto-included': return 'bg-green-800 text-green-200';
      case 'unresolved':    return 'bg-yellow-800 text-yellow-200';
      default:              return 'bg-gray-700 text-gray-400';
    }
  }

  /**
   * LabPBR badge for whichever source currently resolves this key — 'N',
   * 'S', 'PBR' (both), or null. User-supplied ('!') isn't checked here
   * since it lives in the output pack folder and would need an async
   * file-existence check rather than a plain in-memory Set lookup.
   */
  getPBRLabel(key) {
    const override = this.store.getAssetOverride(key);
    if (override === '!') return null;

    const result = this.store.resolveAsset(key);
    const candidates = this.store.assetKeyToTexturePathCandidates(key);
    let textureSet = null;
    let path = null;

    if (result.source === 'rpack' && result.packName) {
      const pack = this.store.rpackIndex.get(result.packName);
      if (pack) {
        textureSet = pack.textures;
        path = result.path;
      }
    } else {
      const [modid] = key.split(':');
      const modData = this.store.modIndex.get(modid);
      if (modData) {
        textureSet = modData.textures;
        path = candidates.find(p => modData.textures.has(p));
      }
    }

    if (!textureSet || !path) return null;
    const pbr = this.store.labPBRCompanions(textureSet, path);
    if (!pbr.n && !pbr.s) return null;
    return pbr.n && pbr.s ? 'PBR' : pbr.n ? 'N' : 'S';
  }

  selectKey(key) {
    this.store.selectedAssetKey = key;
    window.dispatchEvent(new CustomEvent('icon-selected', { detail: { key } }));
  }

  // ── Hover preview popup ─────────────────────────────────────────────

  getSourceLabel(key) {
    const override = this.store.getAssetOverride(key);
    if (override === '!') return 'User-supplied';
    if (override === '-') return 'Mod JAR (explicit)';
    if (override) return override;

    const result = this.store.resolveAsset(key);
    if (result.source === 'rpack' && result.packName) return result.packName;
    return 'Mod JAR (fallback)';
  }

  hoverEnter(key, event) {
    this.hoveredKey = key;
    this._hoverTileRect = event.currentTarget.getBoundingClientRect();
    this._positionPopup(key);
    this._startAnimationIfNeeded(key);
  }

  hoverLeave() {
    this.hoveredKey = null;
    this._hoverTileRect = null;
    this._stopAnimation();
  }

  isAnimated(key, _tick = 0) {
    return this._animData.has(key);
  }

  onPreviewImgLoad(event, key) {
    const img = event.target;
    const prev = this._imgDims.get(key);
    if (prev && prev.w === img.naturalWidth && prev.h === img.naturalHeight) return;

    this._imgDims.set(key, { w: img.naturalWidth, h: img.naturalHeight });
    this._imgDims = new Map(this._imgDims);
    this._imgDimsTick++;

    if (this.hoveredKey === key) this._positionPopup(key);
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

  getPreviewDisplaySize(key, _tick = 0) {
    const anim = this._animData.get(key);
    if (anim) return this._scaledSize(anim.frameW, anim.frameH);
    const dims = this._imgDims.get(key);
    return this._scaledSize(dims?.w ?? 16, dims?.h ?? 16);
  }

  getPreviewBoxStyle(key, _tick = 0) {
    if (!key) return '';
    const { w, h } = this.getPreviewDisplaySize(key, _tick);
    return `width: ${w}px; height: ${h}px;`;
  }

  getPreviewSizeLabel(key, _tick = 0) {
    const anim = this._animData.get(key);
    if (anim) return `${anim.frameW} × ${anim.frameH} px (${anim.order.length} frames)`;
    const dims = this._imgDims.get(key);
    if (!dims) return '…';
    return `${dims.w} × ${dims.h} px`;
  }

  // ── Animation playback (popout preview only) ─────────────────────────

  async _setupAnimation(key, blob, mcmetaBuffer) {
    let meta;
    try {
      meta = JSON5.parse(new TextDecoder().decode(mcmetaBuffer))?.animation;
    } catch (e) {
      console.warn(`Selector: invalid .mcmeta for ${key}`, e);
    }
    if (!meta) { this._teardownAnimation(key); return; }

    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch (e) {
      console.warn(`Selector: failed to decode animated texture for ${key}`, e);
      this._teardownAnimation(key);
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

    const old = this._animData.get(key);
    if (old) old.bitmap.close();
    this._animData.set(key, { bitmap, frameW, frameH, order });
    this._animTick++;

    if (this.hoveredKey === key) {
      this._positionPopup(key);
      this._startAnimationIfNeeded(key);
    }
  }

  _teardownAnimation(key) {
    const old = this._animData.get(key);
    if (!old) return;
    old.bitmap.close();
    this._animData.delete(key);
    this._animTick++;
  }

  _startAnimationIfNeeded(key) {
    this._stopAnimation();
    if (!this._animData.has(key)) return;

    this._animStartTime = performance.now();
    const loop = (now) => {
      if (this.hoveredKey !== key || !this._animData.has(key)) return;
      this._drawAnimFrame(key, now);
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
  _drawAnimFrame(key, now) {
    const canvas = this.hoverCanvasEl;
    const anim = this._animData.get(key);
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

  _positionPopup(key) {
    const tileRect = this._hoverTileRect;
    if (!tileRect) return;

    const { w: imgW, h: imgH } = this.getPreviewDisplaySize(key);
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

  _requestTileRefresh() {
    if (this._tileRefreshQueued) return;
    this._tileRefreshQueued = true;
    requestAnimationFrame(() => {
      this._tileRefreshQueued = false;
      this._tileRefreshTick++;
      this._syncTileLoadStatus();
    });
  }

  _syncTileLoadStatus() {
    this.store.setTileLoadStatus({
      queued: this._queuedKeys.size,
      active: this._loadingKeys.size,
      failed: this._failedSignatures.size,
      limit: this.maxConcurrentLoads
    });
  }

  loadBorderClass(key, _tick = 0) {
    if (this._loadingKeys.has(key)) return 'icon-tile-loading';
    if (this._queuedKeys.has(key)) return 'icon-tile-queued';
    return '';
  }

  getTileUrl(key, _tick = 0) {
    const signature = this._getResolutionSignature(key);
    const cachedSignature = this._resolutionSignatures.get(key);
    if (cachedSignature && cachedSignature !== signature) {
      const staleUrl = this._blobUrls.get(key);
      if (staleUrl) URL.revokeObjectURL(staleUrl);
      this._blobUrls.delete(key);
      this._resolutionSignatures.delete(key);
      this._failedSignatures.delete(key);
      this._teardownAnimation(key);
      this._requestTileRefresh();
    }

    const url = this._blobUrls.get(key) ?? null;
    if (!url) {
      this.enqueueTileTextureLoad(key, signature);
    }
    return url;
  }

  _getResolutionSignature(key) {
    const override = this.store.getAssetOverride(key) ?? '';
    const result = this.store.resolveAsset(key);
    return `${override}|${result.source}|${result.packName ?? ''}|${result.path ?? ''}`;
  }

  enqueueTileTextureLoad(key, signature = this._getResolutionSignature(key)) {
    if (this._blobUrls.has(key) && this._resolutionSignatures.get(key) === signature) return;
    if (this._loadingKeys.get(key) === signature) return;
    if (this._queuedKeys.get(key) === signature) return;
    if (this._failedSignatures.get(key) === signature) return;

    this._queuedKeys.set(key, signature);
    this._loadQueue.push({ key, signature });
    this._requestTileRefresh();
    this._processLoadQueue();
  }

  _processLoadQueue() {
    while (this._activeLoadCount < this.maxConcurrentLoads && this._loadQueue.length > 0) {
      const job = this._loadQueue.shift();
      const latestQueuedSignature = this._queuedKeys.get(job.key);

      // Skip stale jobs superseded by a newer signature for the same key.
      if (latestQueuedSignature !== job.signature) continue;

      if (this._blobUrls.has(job.key) && this._resolutionSignatures.get(job.key) === job.signature) {
        this._queuedKeys.delete(job.key);
        this._requestTileRefresh();
        continue;
      }

      if (this._loadingKeys.get(job.key) === job.signature) continue;

      this._queuedKeys.delete(job.key);
      this._loadingKeys.set(job.key, job.signature);
      this._activeLoadCount++;
      this._requestTileRefresh();

      void this._loadTileTexture(job.key, job.signature).finally(() => {
        if (this._loadingKeys.get(job.key) === job.signature) {
          this._loadingKeys.delete(job.key);
        }
        this._activeLoadCount = Math.max(0, this._activeLoadCount - 1);
        this._requestTileRefresh();
        this._processLoadQueue();
      });
    }
  }

  async _loadTileTexture(key, signature = this._getResolutionSignature(key)) {
    const serial = (this._loadSerial.get(key) ?? 0) + 1;
    this._loadSerial.set(key, serial);

    try {
      const [modid] = key.split(':');
      const result = this.store.resolveAsset(key);
      let buffer = null;
      let mcmetaBuffer = null;

      if (result.source === 'rpack' && result.packName) {
        const pack = this.store.rpackIndex.get(result.packName);
        if (pack && result.path) {
          buffer = await this._rpackLoader.readTexture(pack, result.path);
          if (pack.textures.has(`${result.path}.mcmeta`)) {
            try {
              mcmetaBuffer = await this._rpackLoader.readTexture(pack, `${result.path}.mcmeta`);
            } catch { /* no companion .mcmeta */ }
          }
        }
      }

      if (!buffer) {
        const modData = this.store.modIndex.get(modid);
        if (modData) {
          const candidates = this.store.assetKeyToTexturePathCandidates(key);
          for (const path of candidates) {
            if (modData.textures.has(path)) {
              buffer = await this._jarScanner.extractTexture(modData.jarHandle, path);
              if (modData.textures.has(`${path}.mcmeta`)) {
                try {
                  mcmetaBuffer = await this._jarScanner.extractTexture(modData.jarHandle, `${path}.mcmeta`);
                } catch { /* no companion .mcmeta */ }
              }
              break;
            }
          }
        }
      }

      if (buffer) {
        const isLatestRequest = this._loadSerial.get(key) === serial;
        const isStillCurrent = this._getResolutionSignature(key) === signature;
        if (!isLatestRequest || !isStillCurrent) return;

        const oldUrl = this._blobUrls.get(key);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        const blob = new Blob([buffer], { type: 'image/png' });
        this._blobUrls.set(key, URL.createObjectURL(blob));
        this._resolutionSignatures.set(key, signature);
        this._failedSignatures.delete(key);

        this._teardownAnimation(key);
        if (mcmetaBuffer) await this._setupAnimation(key, blob, mcmetaBuffer);

        this._requestTileRefresh();
      } else {
        // Don't thrash the queue if this source signature cannot currently resolve.
        this._failedSignatures.set(key, signature);
        this._requestTileRefresh();
      }
    } catch (e) {
      this._failedSignatures.set(key, signature);
      this._requestTileRefresh();
      console.warn(`Failed to load texture for ${key}`, e);
    }
  }

  // ── Drag-and-drop texture upload ──────────────────────────────────────

  dragOver(event) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  async drop(event, key) {
    event.preventDefault();
    const file = event.dataTransfer.files?.[0];
    if (!file || file.type !== 'image/png') return;
    await this._writeUserTexture(key, file);
  }

  async _writeUserTexture(key, file) {
    if (!this.store.outputPackHandle) return;
    const [modid] = key.split(':');

    // Prefer whichever texture subfolder the mod jar actually has this asset in
    const modData = this.store.modIndex.get(modid);
    const candidates = this.store.assetKeyToTexturePathCandidates(key);
    let destPath = candidates[0];
    if (modData) {
      const existing = candidates.find(path => modData.textures.has(path));
      if (existing) destPath = existing;
    }

    const buffer = await file.arrayBuffer();
    await this._fs.writeFile(this.store.outputPackHandle, destPath, buffer);

    this.store.setAssetOverride(key, '!');

    // Revoke old blob and update immediately to avoid waiting for reload.
    const oldUrl = this._blobUrls.get(key);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    const blob = new Blob([buffer], { type: 'image/png' });
    this._blobUrls.set(key, URL.createObjectURL(blob));
    const nextSignature = this._getResolutionSignature(key);
    this._resolutionSignatures.set(key, nextSignature);
    this._failedSignatures.delete(key);
    this._teardownAnimation(key);
    this._requestTileRefresh();
  }

  detached() {
    for (const url of this._blobUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this._blobUrls.clear();
    this._resolutionSignatures.clear();
    this._loadingKeys.clear();
    this._queuedKeys.clear();
    this._failedSignatures.clear();
    this._loadQueue = [];
    this._activeLoadCount = 0;
    this._loadSerial.clear();
    this._tileRefreshQueued = false;
    this._syncTileLoadStatus();
    this._stopAnimation();
    for (const key of this._animData.keys()) this._teardownAnimation(key);
    this.hoveredKey = null;
    this._hoverTileRect = null;
    this._imgDims.clear();
  }
}
