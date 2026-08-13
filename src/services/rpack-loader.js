import { singleton, resolve } from 'aurelia';
import JSZip from 'jszip';
import { FileSystemService } from './file-system';

const ZIP_CACHE_SIZE = 3;

@singleton()
export class RPackLoaderService {
  _fs = resolve(FileSystemService);

  // Bounded LRU cache of parsed JSZip instances, keyed by pack name. JSZip
  // parses each entry as a zero-copy view into one shared backing buffer
  // for the whole archive, so keeping any entry alive keeps the entire
  // (often tens-of-MB) zip resident. Scanning only records path names —
  // actual content is re-read lazily here, bounded to a few packs at once
  // instead of every pack ever scanned for the life of the session.
  // Map iteration order = insertion order, so delete+re-set on access
  // keeps it behaving as an LRU (oldest entry is always the first key).
  _zipCache = new Map();

  // In-flight load promises, keyed by pack name — dedupes concurrent
  // readTexture() calls for the same not-yet-cached pack (e.g. several
  // tiles resolving to the same pack loading at once) so we don't kick
  // off multiple simultaneous full-zip parses of the same archive.
  _pendingZipLoads = new Map();

  /**
   * Scan a directory of resource packs (resourcepacksHandle or an external folder).
   * Handles both unzipped folder packs and .zip packs.
   * Indexes every file in the pack (not just item/block textures) — the
   * bulk asset copy and per-texture .mcmeta lookups in PackBuilderService
   * both need the full inventory, not just item/block .png paths.
   * Returns Map<packName, { dirHandle, textures, isZip, name? }>
   *
   * Folder packs: textures is Map<internalPath, FileSystemFileHandle>.
   * Zip packs:    textures is Set<internalPath> (names only — content is
   *               NOT retained here, see readTexture()/_getZip()).
   */
  async scanRPackDir(dirHandle, outputPackName = null) {
    const rpackIndex = new Map();
    const entries = await this._fs.listEntries(dirHandle);

    for (const { name, handle } of entries) {
      if (name === outputPackName) continue;

      if (handle.kind === 'directory') {
        await this._scanFolderPack(name, handle, rpackIndex);
      } else if (handle.kind === 'file' && name.endsWith('.zip')) {
        await this._scanZipPack(name, handle, rpackIndex);
      }
    }

    return rpackIndex;
  }

  async _scanFolderPack(name, dirHandle, rpackIndex) {
    try {
      await dirHandle.getFileHandle('pack.mcmeta');
    } catch {
      return; // no pack.mcmeta — not a valid rPack
    }

    const textures = new Map();
    for await (const { path, handle: fh } of this._fs.walkDirectory(dirHandle)) {
      textures.set(path, fh);
    }
    rpackIndex.set(name, { dirHandle, textures, isZip: false });
  }

  /**
   * Index a zip pack's file listing only — does NOT retain the parsed zip
   * or any entry reference. Content is re-read lazily via readTexture(),
   * bounded by _zipCache, instead of holding every scanned pack's full
   * raw bytes resident for the whole session.
   */
  async _scanZipPack(fileName, fileHandle, rpackIndex) {
    try {
      const buffer = await this._fs.readFile(fileHandle);
      const zip = await JSZip.loadAsync(buffer);
      if (!zip.files['pack.mcmeta']) return;

      const textures = new Set();
      for (const [path, entry] of Object.entries(zip.files)) {
        if (!entry.dir) textures.add(path);
      }
      const packName = fileName.replace(/\.zip$/, '');
      rpackIndex.set(packName, { dirHandle: fileHandle, textures, isZip: true, name: packName });
    } catch (e) {
      console.warn(`Failed to scan zip rPack: ${fileName}`, e);
    }
  }

  /**
   * Check a folder-type rPack for pack_project.json.
   * Returns parsed JSON or null.
   */
  async tryLoadProjectFile(packDirHandle) {
    try {
      const fh = await packDirHandle.getFileHandle('pack_project.json');
      const text = await this._fs.readText(fh);
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  /** Get (or lazily re-open) the parsed JSZip instance for a zip-type pack. */
  async _getZip(rpackEntry) {
    const key = rpackEntry.name;
    const cached = this._zipCache.get(key);
    if (cached) {
      this._zipCache.delete(key);
      this._zipCache.set(key, cached);  // refresh recency
      return cached;
    }

    const pending = this._pendingZipLoads.get(key);
    if (pending) return pending;

    const loadPromise = (async () => {
      const buffer = await this._fs.readFile(rpackEntry.dirHandle);
      return await JSZip.loadAsync(buffer);
    })();
    this._pendingZipLoads.set(key, loadPromise);

    try {
      const zip = await loadPromise;
      this._zipCache.set(key, zip);
      while (this._zipCache.size > ZIP_CACHE_SIZE) {
        this._zipCache.delete(this._zipCache.keys().next().value);
      }
      return zip;
    } finally {
      this._pendingZipLoads.delete(key);
    }
  }

  /**
   * Read a texture from a pack entry as ArrayBuffer.
   * rpackEntry is the value from rpackIndex.
   */
  async readTexture(rpackEntry, internalPath) {
    if (!rpackEntry.textures.has(internalPath)) {
      throw new Error(`Texture not found in pack: ${internalPath}`);
    }

    if (rpackEntry.isZip) {
      const zip = await this._getZip(rpackEntry);
      const file = zip.files[internalPath];
      if (!file) throw new Error(`Texture not found in pack: ${internalPath}`);
      return await file.async('arraybuffer');
    } else {
      const handle = rpackEntry.textures.get(internalPath);
      return await this._fs.readFile(handle);
    }
  }
}
