import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';
import { FileSystemService } from '../services/file-system';
import { JarScannerService } from '../services/jar-scanner';
import { RPackLoaderService } from '../services/rpack-loader';

export class CtmCombine {
  store        = resolve(ProjectStore);
  _fs          = resolve(FileSystemService);
  _jarScanner  = resolve(JarScannerService);
  _rpackLoader = resolve(RPackLoaderService);

  editingId       = null;
  name            = '';
  baseAssetKey    = null;
  connectAssetKey = null;
  baseUrl         = null;
  connectUrl      = null;

  // Per-field load generation counters — guard against a stale, later-
  // arriving _loadPreviewUrl() result overwriting a newer selection when
  // the <select> changes rapidly or edit() is called again before the
  // previous load resolves (see onBaseChange/onConnectChange).
  _baseLoadTick    = 0;
  _connectLoadTick = 0;

  constructor() {
    window.ctmCombine = this;  // for debugging
  }

  get canSave() {
    return !!this.name.trim() && !!this.baseAssetKey && !!this.connectAssetKey;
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

  /**
   * True when a stored key (from a saved composite) isn't among the
   * currently-known asset keys — e.g. its backing mod jar was removed, or
   * mods haven't been rescanned yet. The <select> structurally can't
   * represent a value with no matching <option>, so the template falls
   * back to showing the raw key as plain text in this case, without
   * discarding it.
   */
  get baseKeyMissing() {
    return !!this.baseAssetKey && !this.knownAssetKeys.includes(this.baseAssetKey);
  }

  get connectKeyMissing() {
    return !!this.connectAssetKey && !this.knownAssetKeys.includes(this.connectAssetKey);
  }

  async onBaseChange() {
    const tick = ++this._baseLoadTick;
    const url = await this._loadPreviewUrl(this.baseAssetKey);
    if (tick !== this._baseLoadTick) {
      // A newer load (or startNew/detached) superseded this one — discard
      // whatever we just loaded instead of overwriting a fresher result.
      if (url) URL.revokeObjectURL(url);
      return;
    }
    if (this.baseUrl) URL.revokeObjectURL(this.baseUrl);
    this.baseUrl = url;
  }

  async onConnectChange() {
    const tick = ++this._connectLoadTick;
    const url = await this._loadPreviewUrl(this.connectAssetKey);
    if (tick !== this._connectLoadTick) {
      if (url) URL.revokeObjectURL(url);
      return;
    }
    if (this.connectUrl) URL.revokeObjectURL(this.connectUrl);
    this.connectUrl = url;
  }

  async _loadPreviewUrl(key) {
    if (!key) return null;

    try {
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
      } else if (result.source === 'user' && this.store.outputPackHandle) {
        buffer = await this._readUserSupplied(candidates);
      }

      if (!buffer) return null;
      return URL.createObjectURL(new Blob([buffer], { type: 'image/png' }));
    } catch (e) {
      console.warn(`CtmCombine: failed to load preview for ${key}`, e);
      return null;
    }
  }

  /** Mirrors icon-editor.js's _loadUserSupplied: reads a "!" (user-supplied) asset's bytes from the output pack. */
  async _readUserSupplied(candidates) {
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

  startNew() {
    // Invalidate any in-flight load so a late result can't clobber the
    // reset state below.
    this._baseLoadTick++;
    this._connectLoadTick++;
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
    if (!this.canSave) return;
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
    // Invalidate any in-flight load so a late resolution revokes its own
    // freshly-created URL instead of assigning one nothing will ever revoke.
    this._baseLoadTick++;
    this._connectLoadTick++;
    if (this.baseUrl) URL.revokeObjectURL(this.baseUrl);
    if (this.connectUrl) URL.revokeObjectURL(this.connectUrl);
  }
}
