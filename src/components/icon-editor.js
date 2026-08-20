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

  constructor() {
    window.iconEditor = this;  // for debugging
  }

  setView(view) {
    this.activeView = view;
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
  }
}
