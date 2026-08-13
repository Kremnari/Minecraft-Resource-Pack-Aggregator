import { singleton, resolve } from 'aurelia';
import { ProjectStore } from './project-store';
import { RPackLoaderService } from './rpack-loader';
import { JarScannerService } from './jar-scanner';
import { FileSystemService } from './file-system';

const TIERS = [1024, 2048, 4096, 8192, 16384];
const BUCKET_RE = /^assets\/[^/]+\/textures\/(items|blocks)\/(.+)\.png$/;
const LABPBR_COMPANION_RE = /_[ns]$/;

@singleton()
export class AtlasAuditService {
  _store       = resolve(ProjectStore);
  _rpackLoader = resolve(RPackLoaderService);
  _jarScanner  = resolve(JarScannerService);
  _fs          = resolve(FileSystemService);

  // Physical source identity ("mod|modid|path", "rpack|packName|path",
  // "user|assetKey") -> { w, h } atlas footprint, post-mcmeta-frame fix.
  // Persists for the session — a texture's own pixel size never changes
  // just because resolution priority changed, so this stays valid across
  // rescans triggered by reorders/overrides.
  _sizeCache = new Map();
  _failedIdentities = new Set();

  reset() {
    this._sizeCache.clear();
    this._failedIdentities.clear();
  }

  /**
   * Full audit pass: resolve every items/blocks icon project-wide, decode
   * any physical source not yet measured (grouped by pack/mod so each
   * pack's zip / mod's jar is only opened once per scan), and return
   * { blocks, items } stats. Cheap on repeat calls once the size cache is
   * warm — only newly-appeared physical sources get decoded.
   */
  async scan(onProgress) {
    const { blocks, items } = this._resolveAll();

    const identities = new Set();
    for (const { identity } of blocks) identities.add(identity);
    for (const { identity } of items) identities.add(identity);

    const missing = [...identities].filter(
      id => !this._sizeCache.has(id) && !this._failedIdentities.has(id)
    );

    const groups = new Map();
    for (const id of missing) {
      const groupKey = id.slice(0, id.lastIndexOf('|'));
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push(id);
    }

    for (const [groupKey, ids] of groups) {
      const type = groupKey.split('|')[0];
      if (type === 'mod') {
        await this._measureModGroup(groupKey.split('|')[1], ids);
      } else {
        for (const id of ids) {
          try {
            this._sizeCache.set(id, await this._measure(id));
          } catch (e) {
            this._failedIdentities.add(id);
            console.warn(`Atlas audit: failed to measure ${id}`, e);
          }
        }
      }
      onProgress?.(this._aggregateAll(blocks, items));
    }

    return this._aggregateAll(blocks, items);
  }

  /** Synchronous pass: bucket + winning physical source per icon. No decoding. */
  _resolveAll() {
    const blocks = [];
    const items = [];

    for (const [modid, modData] of this._store.modIndex) {
      for (const path of modData.textures) {
        const match = path.match(BUCKET_RE);
        if (!match) continue;
        const [, kind, relPath] = match;
        if (LABPBR_COMPANION_RE.test(relPath)) continue;  // _n/_s mirror the base atlas
        const key = `${modid}:${kind}/${relPath}`;
        const identity = this._sourceIdentity(key);
        if (!identity) continue;
        (kind === 'blocks' ? blocks : items).push({ key, identity });
      }
    }

    return { blocks, items };
  }

  _sourceIdentity(key) {
    const result = this._store.resolveAsset(key);

    if (result.source === 'user') return `user|${key}`;

    if (result.source === 'rpack' && result.packName) {
      const pack = this._store.rpackIndex.get(result.packName);
      if (!pack) return null;
      const path = result.path ?? this._store.assetKeyToTexturePathCandidates(key)
        .map(p => this._store._applyRemap(result.packName, p))
        .find(p => pack.textures.has(p));
      if (!path) return null;
      return `rpack|${result.packName}|${path}`;
    }

    const [modid] = key.split(':');
    const modData = this._store.modIndex.get(modid);
    if (!modData) return null;
    const path = this._store.assetKeyToTexturePathCandidates(key).find(p => modData.textures.has(p));
    if (!path) return null;
    return `mod|${modid}|${path}`;
  }

  /** Measures a non-mod (rpack/user) identity. Mod identities go through _measureModGroup. */
  async _measure(identity) {
    const [type, a, b] = identity.split('|');

    if (type === 'rpack') {
      const pack = this._store.rpackIndex.get(a);
      if (!pack) throw new Error(`Pack not found: ${a}`);
      const hasMcmeta = pack.textures.has(`${b}.mcmeta`);
      const buffer = await this._rpackLoader.readTexture(pack, b);
      return await this._decodeSize(buffer, hasMcmeta);
    }

    if (type === 'user') {
      const key = a;
      if (!this._store.outputPackHandle) throw new Error('No output pack');
      for (const path of this._store.assetKeyToTexturePathCandidates(key)) {
        try {
          const fh = await this._fs.getFileHandleAtPath(this._store.outputPackHandle, path);
          const buffer = await this._fs.readFile(fh);
          let hasMcmeta = false;
          try {
            await this._fs.getFileHandleAtPath(this._store.outputPackHandle, `${path}.mcmeta`);
            hasMcmeta = true;
          } catch { /* no companion .mcmeta */ }
          return await this._decodeSize(buffer, hasMcmeta);
        } catch { /* try next candidate */ }
      }
      throw new Error(`User-supplied texture not found: ${key}`);
    }

    throw new Error(`Unknown source type: ${type}`);
  }

  /** Batch-measures every icon resolving to one mod jar in a single zip parse. */
  async _measureModGroup(modid, identities) {
    const modData = this._store.modIndex.get(modid);
    if (!modData) {
      for (const id of identities) this._failedIdentities.add(id);
      return;
    }

    const paths = identities.map(id => id.split('|')[2]);
    let buffers;
    try {
      buffers = await this._jarScanner.extractTextures(modData.jarHandle, paths);
    } catch (e) {
      for (const id of identities) this._failedIdentities.add(id);
      console.warn(`Atlas audit: failed to batch-extract from mod ${modid}`, e);
      return;
    }

    for (const id of identities) {
      const path = id.split('|')[2];
      const buffer = buffers.get(path);
      if (!buffer) { this._failedIdentities.add(id); continue; }
      try {
        const hasMcmeta = modData.textures.has(`${path}.mcmeta`);
        this._sizeCache.set(id, await this._decodeSize(buffer, hasMcmeta));
      } catch (e) {
        this._failedIdentities.add(id);
        console.warn(`Atlas audit: failed to decode ${id}`, e);
      }
    }
  }

  /**
   * Decodes a PNG buffer to its atlas footprint. Animated textures (has a
   * .mcmeta sibling) are stored as a vertical strip of stacked frames, so
   * only one square frame (width × width) actually occupies atlas space.
   */
  async _decodeSize(buffer, hasMcmeta) {
    const bitmap = await createImageBitmap(new Blob([buffer], { type: 'image/png' }));
    const size = hasMcmeta ? { w: bitmap.width, h: bitmap.width } : { w: bitmap.width, h: bitmap.height };
    bitmap.close();
    return size;
  }

  _aggregateAll(blocks, items) {
    return { blocks: this._aggregateBucket(blocks), items: this._aggregateBucket(items) };
  }

  _aggregateBucket(list) {
    let totalArea = 0;
    let pending = 0;
    const sizeCounts = new Map();

    for (const { identity } of list) {
      if (this._failedIdentities.has(identity)) continue;
      const size = this._sizeCache.get(identity);
      if (!size) { pending++; continue; }
      totalArea += size.w * size.h;
      const sizeKey = `${size.w}x${size.h}`;
      sizeCounts.set(sizeKey, (sizeCounts.get(sizeKey) ?? 0) + 1);
    }

    const tier = TIERS.find(t => t * t >= totalArea) ?? TIERS[TIERS.length - 1];
    const pct = (totalArea / (tier * tier)) * 100;

    return { count: list.length, totalArea, tier, pct, pending, sizeCounts };
  }
}
