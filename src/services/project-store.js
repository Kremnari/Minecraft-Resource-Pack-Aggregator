import { singleton, resolve } from 'aurelia';
import { FileSystemService } from './file-system';
import { PackBuilderService } from './pack-builder';

@singleton()
export class ProjectStore {

  // ── Directory handles (re-acquired each session) ──────────────────────
  minecraftDirHandle  = null;
  modsHandle          = null;
  resourcepacksHandle = null;
  outputPackHandle    = null;
  externalRPackHandles = [];
  vanillaJarHandle    = null;

  // ── Scanned data (built at load time) ────────────────────────────────
  modIndex   = new Map();  // modid → { jarName, jarHandle, textures: Set<path> }
  rpackIndex = new Map();  // packName → { dirHandle, textures: Map<path, entry>, isZip }

  // ── Project file contents (mirrors pack_project.json) ─────────────────
  project = {
    pack_meta: { name: '', description: '', pack_format: 3, mc_version: '1.12.2' },
    rpack_order: [],
    external_rpack_dirs: [],
    vanilla_jar_name: null,
    path_remaps: {},
    assets: {},
    ctm_textures: [],
    ctm_properties: []
  };

  get ctmTextures() {
    return this.project.ctm_textures ?? [];
  }

  get ctmProperties() {
    return this.project.ctm_properties ?? [];
  }

  // ── UI navigation state ───────────────────────────────────────────────
  selectedModId    = null;
  selectedNavPath  = null;
  selectedAssetKey = null;

  // ── Loading state ─────────────────────────────────────────────────────
  isLoading       = false;
  loadingMessage  = '';
  errorMessage    = '';
  tileLoadStatus  = { queued: 0, active: 0, failed: 0, limit: 0 };

  // ── Autosave ──────────────────────────────────────────────────────────
  autosaveEnabled    = true;
  autosaveIntervalMs = 10 * 60 * 1000;  // changeable via console
  isDirty            = false;
  _autosaveTimer     = null;

  // Bumped on every resolution-relevant change (markDirty(), plus explicit
  // bumps after mod/rpack scans) — AtlasAuditService consumers watch this
  // to know when to re-run their (mostly cached, cheap) recompute.
  atlasTick = 0;

  // While true, atlas-audit suppresses its tick-triggered background
  // rescans (e.g. while the RP sources modal is open and reorders/adds
  // are firing markDirty() repeatedly) — the modal forces one recalc on close.
  atlasPaused = false;

  _fs          = resolve(FileSystemService);
  _packBuilder = resolve(PackBuilderService);

  // ── Texture resolution ────────────────────────────────────────────────

  /**
   * Returns the resolved source for a given asset key.
   * Result: { source: 'user'|'rpack'|'mod', packName?, path? }
   */
  resolveAsset(key) {
    const override = this.getAssetOverride(key);

    if (override === '!') return { source: 'user',  packName: null };
    if (override === '-') return { source: 'mod',   packName: null };

    const candidates = this.assetKeyToTexturePathCandidates(key);

    if (override) {
      const pack = this.rpackIndex.get(override);
      const path = pack
        ? candidates.map(p => this._applyRemap(override, p)).find(p => pack.textures.has(p))
        : undefined;
      return { source: 'rpack', packName: override, path };
    }

    for (let i = this.project.rpack_order.length - 1; i >= 0; i--) {
      const packName = this.project.rpack_order[i];
      const pack     = this.rpackIndex.get(packName);
      if (!pack) continue;

      for (const path of candidates) {
        const remapped = this._applyRemap(packName, path);
        if (pack.textures.has(remapped)) {
          return { source: 'rpack', packName, path: remapped };
        }
      }
    }

    return { source: 'mod', packName: null };
  }

  assetKeyFromTexturePath(path) {
    const match = path.match(/^assets\/([^/]+)\/textures\/(.+)\.png$/);
    if (!match) return null;
    const [, modid, relPath] = match;
    return `${modid}:${relPath}`;
  }

  assetKeyToTexturePathCandidates(key) {
    const [modid, right = ''] = key.split(':');
    if (!modid || !right) return [];

    // Preferred format: modid:<subfolder>/<relpath> — any textures/
    // subfolder (items, blocks, gui, entity, ...), not just items|blocks.
    if (right.includes('/')) {
      return [`assets/${modid}/textures/${right}.png`];
    }

    // Backward-compatible legacy format: modid:itemname
    return [
      `assets/${modid}/textures/items/${right}.png`,
      `assets/${modid}/textures/blocks/${right}.png`
    ];
  }

  _legacyAssetKey(key) {
    const [modid, right = ''] = key.split(':');
    if (!modid || !right) return null;
    if (right.startsWith('items/')) return `${modid}:${right.slice('items/'.length)}`;
    if (right.startsWith('blocks/')) return `${modid}:${right.slice('blocks/'.length)}`;
    return null;
  }

  getAssetOverride(key) {
    const direct = this.project.assets[key];
    if (direct !== undefined) return direct;
    const legacyKey = this._legacyAssetKey(key);
    if (!legacyKey) return undefined;
    return this.project.assets[legacyKey];
  }

  _applyRemap(packName, path) {
    return this.project.path_remaps?.[packName]?.[path] ?? path;
  }

  /**
   * LabPBR convention: a base texture `foo.png` has optional companion
   * maps `foo_n.png` (normal) and `foo_s.png` (specular), same directory.
   * `textureSet` is any pack's or mod's `textures` collection (Set or Map
   * both support `.has()`); `basePath` is the resolved base texture path.
   */
  labPBRCompanions(textureSet, basePath) {
    if (!textureSet || !basePath || !basePath.endsWith('.png')) return { n: false, s: false };
    const stem = basePath.slice(0, -'.png'.length);
    return {
      n: textureSet.has(`${stem}_n.png`),
      s: textureSet.has(`${stem}_s.png`)
    };
  }

  validateCtmProperties(entry) {
    const BLOCK_ID_RE = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/i;
    const METADATA_RANGE_RE = /^[0-9]+(-[0-9]+)?(,[0-9]+(-[0-9]+)?)*$/;
    const errors = [];

    if (!entry.matchBlocks?.length) {
      errors.push({ field: 'matchBlocks', message: 'matchBlocks is required and must be non-empty' });
    } else if (entry.matchBlocks.some(b => !BLOCK_ID_RE.test(b))) {
      errors.push({ field: 'matchBlocks', message: 'Each matchBlocks entry must look like modid:name' });
    }

    if (entry.connect === 'list' && !entry.connectBlocks?.length) {
      errors.push({ field: 'connectBlocks', message: 'connectBlocks is required and must be non-empty when connect is "list"' });
    } else if (entry.connectBlocks?.some(b => !BLOCK_ID_RE.test(b))) {
      errors.push({ field: 'connectBlocks', message: 'Each connectBlocks entry must look like modid:name' });
    }

    if (entry.connectMetadata && !METADATA_RANGE_RE.test(entry.connectMetadata)) {
      errors.push({ field: 'connectMetadata', message: 'connectMetadata must be a number, range (e.g. "0-3"), or comma-separated combination' });
    }

    if (entry.abuttingBlocks?.some(b => !BLOCK_ID_RE.test(b))) {
      errors.push({ field: 'abuttingBlocks', message: 'Each abuttingBlocks entry must look like modid:name' });
    }

    if (entry.abuttingMetadata && !METADATA_RANGE_RE.test(entry.abuttingMetadata)) {
      errors.push({ field: 'abuttingMetadata', message: 'abuttingMetadata must be a number, range (e.g. "0-3"), or comma-separated combination' });
    }

    if (entry.renderLayer !== undefined && entry.renderLayer !== null && entry.renderLayer !== '') {
      const rl = Number(entry.renderLayer);
      if (!Number.isInteger(rl) || rl < 0) {
        errors.push({ field: 'renderLayer', message: 'renderLayer must be a non-negative integer' });
      } else if (rl > 0 && entry.method !== 'ctm_compact') {
        errors.push({ field: 'renderLayer', message: 'renderLayer greater than 0 requires method "ctm_compact" (layering is not implemented for other methods)' });
      }
    }

    if (!entry.tiles?.trim()) {
      errors.push({ field: 'tiles', message: 'tiles is required' });
    }

    if (entry.weight !== undefined && entry.weight !== null && entry.weight !== '' && Number.isNaN(Number(entry.weight))) {
      errors.push({ field: 'weight', message: 'weight must be a number' });
    }

    return errors;
  }

  setTileLoadStatus(status) {
    this.tileLoadStatus = {
      queued: status?.queued ?? 0,
      active: status?.active ?? 0,
      failed: status?.failed ?? 0,
      limit: status?.limit ?? 0
    };
  }

  /** Mark state changed, schedule autosave if enabled */
  markDirty() {
    this.isDirty = true;
    this.atlasTick++;
    if (this.autosaveEnabled && !this._autosaveTimer) {
      this._autosaveTimer = setTimeout(() => this.save(), this.autosaveIntervalMs);
    }
  }

  /** Bump atlasTick without marking the project dirty (e.g. after a scan). */
  bumpAtlasTick() {
    this.atlasTick++;
  }

  async save() {
    this._autosaveTimer = null;
    if (!this.outputPackHandle) return;
    try {
      await this._packBuilder.saveProjectFile(this.project, this.outputPackHandle);
      this.isDirty = false;
    } catch (e) {
      console.error('Save failed:', e);
      this.errorMessage = 'Save failed: ' + e.message;
    }
  }

  startAutosave() {
    this.stopAutosave();
    if (this.autosaveEnabled && this.isDirty) {
      this._autosaveTimer = setTimeout(() => this.save(), this.autosaveIntervalMs);
    }
  }

  stopAutosave() {
    if (this._autosaveTimer) {
      clearTimeout(this._autosaveTimer);
      this._autosaveTimer = null;
    }
  }

  /** Set an asset override and mark dirty */
  setAssetOverride(key, value) {
    const legacyKey = this._legacyAssetKey(key);
    if (legacyKey && legacyKey !== key) {
      delete this.project.assets[legacyKey];
    }
    this.project.assets[key] = value;
    this.project = { ...this.project };  // trigger reactivity
    this.markDirty();
  }

  /** Add or update a path remap entry */
  setPathRemap(packName, oldPath, newPath) {
    if (!this.project.path_remaps[packName]) {
      this.project.path_remaps[packName] = {};
    }
    if (newPath) {
      this.project.path_remaps[packName][oldPath] = newPath;
    } else {
      delete this.project.path_remaps[packName][oldPath];
    }
    this.project = { ...this.project };
    this.markDirty();
  }

  addCtmTexture(entry) {
    const record = { id: crypto.randomUUID(), ...entry };
    (this.project.ctm_textures ??= []).push(record);
    this.project = { ...this.project };
    this.markDirty();
    return record;
  }

  updateCtmTexture(id, patch) {
    const list = this.project.ctm_textures ?? [];
    const idx = list.findIndex(t => t.id === id);
    if (idx === -1) return;
    list[idx] = { ...list[idx], ...patch };
    this.project = { ...this.project };
    this.markDirty();
  }

  removeCtmTexture(id) {
    this.project.ctm_textures = (this.project.ctm_textures ?? []).filter(t => t.id !== id);
    // Two arrays backfill independently — ctm_properties may still be
    // undefined even when ctm_textures is populated, so this guards on
    // its own rather than assuming removeCtmTexture's own backfill above
    // covers it.
    for (const p of this.project.ctm_properties ?? []) {
      if (p.textureRef === id) p.textureRef = null;
    }
    this.project = { ...this.project };
    this.markDirty();
  }

  addCtmProperties(entry) {
    const record = { id: crypto.randomUUID(), ...entry };
    (this.project.ctm_properties ??= []).push(record);
    this.project = { ...this.project };
    this.markDirty();
    return record;
  }

  updateCtmProperties(id, patch) {
    const list = this.project.ctm_properties ?? [];
    const idx = list.findIndex(p => p.id === id);
    if (idx === -1) return;
    list[idx] = { ...list[idx], ...patch };
    this.project = { ...this.project };
    this.markDirty();
  }

  removeCtmProperties(id) {
    this.project.ctm_properties = (this.project.ctm_properties ?? []).filter(p => p.id !== id);
    this.project = { ...this.project };
    this.markDirty();
  }

  constructor() {
    window.agg = this;  // for debugging
  }
}
