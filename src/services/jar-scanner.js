import { singleton, resolve } from 'aurelia';
import JSZip from 'jszip';
import { FileSystemService } from './file-system';

const TEXTURE_REGEX = /^assets\/([^/]+)\/textures\//;

@singleton()
export class JarScannerService {
  _fs = resolve(FileSystemService);

  /**
   * Scan all .jar files in modsHandle.
   * Returns Map<modid, { jarName, jarHandle, textures: Set<internalPath> }>
   */
  async scanMods(modsHandle) {
    const modIndex = new Map();
    const entries = await this._fs.listEntries(modsHandle);

    for (const { name, handle } of entries) {
      if (handle.kind !== 'file' || !name.endsWith('.jar')) continue;
      await this._indexJarInto(modIndex, name, handle);
    }

    return modIndex;
  }

  /**
   * Scan a single known jar file (e.g. a vanilla client jar picked by the
   * user) using the same modid/texture extraction as scanMods.
   * Returns Map<modid, { jarName, jarHandle, textures: Set<internalPath> }>
   */
  async scanSingleJar(name, handle) {
    const modIndex = new Map();
    await this._indexJarInto(modIndex, name, handle);
    return modIndex;
  }

  async _indexJarInto(modIndex, name, handle) {
    try {
      const buffer = await this._fs.readFile(handle);
      const zip = await JSZip.loadAsync(buffer);

      for (const [path, entry] of Object.entries(zip.files)) {
        if (entry.dir) continue;
        const match = path.match(TEXTURE_REGEX);
        if (!match) continue;

        const modid = match[1];
        if (!modIndex.has(modid)) {
          modIndex.set(modid, { jarName: name, jarHandle: handle, textures: new Set() });
        }
        modIndex.get(modid).textures.add(path);
      }
    } catch (e) {
      console.warn(`Failed to scan jar: ${name}`, e);
    }
  }

  /**
   * Extract a single texture from a jar as ArrayBuffer.
   */
  async extractTexture(jarHandle, internalPath) {
    const buffer = await this._fs.readFile(jarHandle);
    const zip = await JSZip.loadAsync(buffer);
    const file = zip.files[internalPath];
    if (!file) throw new Error(`Texture not found in jar: ${internalPath}`);
    return await file.async('arraybuffer');
  }

  /**
   * Extract multiple textures from a jar in a single parse pass — avoids
   * re-parsing the whole jar per texture when many paths are needed at
   * once (e.g. the atlas audit measuring every icon from one mod).
   * Returns Map<internalPath, ArrayBuffer> (missing paths are omitted).
   */
  async extractTextures(jarHandle, internalPaths) {
    const buffer = await this._fs.readFile(jarHandle);
    const zip = await JSZip.loadAsync(buffer);
    const result = new Map();
    for (const path of internalPaths) {
      const file = zip.files[path];
      if (!file) continue;
      result.set(path, await file.async('arraybuffer'));
    }
    return result;
  }
}
