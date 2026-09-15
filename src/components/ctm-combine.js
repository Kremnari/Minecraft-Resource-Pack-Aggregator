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
