import { singleton, resolve } from 'aurelia';
import JSZip from 'jszip';
import { FileSystemService } from './file-system';
import { JarScannerService } from './jar-scanner';
import { RPackLoaderService } from './rpack-loader';

const TEXTURE_PNG_RE = /^assets\/.*\/textures\/.*\.png$/;
const TEXTURE_MCMETA_RE = /^assets\/.*\/textures\/.*\.png\.mcmeta$/;

@singleton()
export class PackBuilderService {
  _fs = resolve(FileSystemService);
  _jarScanner = resolve(JarScannerService);
  _rpackLoader = resolve(RPackLoaderService);

  /**
   * Full build: assembles a zip from current project state.
   * Returns the zip as an ArrayBuffer (caller writes it to disk).
   * onProgress(done, total), if given, is called as source-pack files are
   * bulk-copied and again as per-asset overrides are applied — the two
   * phases that actually take real time on a large pack.
   */
  async buildZip(project, modIndex, rpackIndex, outputPackHandle, onProgress) {
    const zip = new JSZip();

    const totalPackFiles = project.rpack_order.reduce((sum, name) => {
      const pack = rpackIndex.get(name);
      return sum + (pack ? pack.textures.size : 0);
    }, 0);
    const total = totalPackFiles + Object.keys(project.assets).length;
    let done = 0;
    onProgress?.(done, total);

    // 1. Write pack.mcmeta
    const mcmeta = {
      pack: {
        pack_format: project.pack_meta.pack_format,
        description: project.pack_meta.description || ''
      }
    };
    zip.file('pack.mcmeta', JSON.stringify(mcmeta, null, 2));

    // 2 & 3. Walk rpack_order (last-wins) copying every asset. Texture
    // .png files (any textures/ subfolder — items, blocks, gui, entity,
    // ...) bring their .png.mcmeta sibling along from the *same* source
    // pack — the mcmeta is not resolved independently via bulk last-wins,
    // it just follows whichever pack's png wins here (defaults only;
    // step 4 re-applies this same pairing for explicit overrides).
    for (const packName of project.rpack_order) {
      const pack = rpackIndex.get(packName);
      if (!pack) continue;
      const remaps = project.path_remaps?.[packName] ?? {};

      for (const path of pack.textures.keys()) {
        // Our own pack.mcmeta is written in step 1 — never let a source
        // pack's copy clobber it. Texture .mcmeta siblings are copied
        // below, tied to their .png, not as an independent bulk entry.
        if (path === 'pack.mcmeta' || TEXTURE_MCMETA_RE.test(path)) continue;

        const destPath = remaps[path] ?? path;
        try {
          zip.file(destPath, await this._rpackLoader.readTexture(pack, path));
        } catch (e) {
          console.warn(`Pack build: failed to copy ${path} from ${packName}`, e);
          continue;
        }

        if (TEXTURE_PNG_RE.test(path)) {
          if (pack.textures.has(path + '.mcmeta')) {
            try {
              zip.file(destPath + '.mcmeta', await this._rpackLoader.readTexture(pack, path + '.mcmeta'));
            } catch (e) {
              console.warn(`Pack build: failed to copy sibling mcmeta for ${path} from ${packName}`, e);
            }
          } else {
            // This pack's .png has no .mcmeta of its own — clear any stale
            // .mcmeta a lower-priority pack left at this path, otherwise a
            // leftover animation mcmeta ends up paired with a single-frame
            // png and Minecraft renders it as a missing texture.
            zip.remove(destPath + '.mcmeta');
          }
        }

        done++;
        onProgress?.(done, total);
      }
    }

    // 4. Apply assets overrides
    for (const [key, value] of Object.entries(project.assets)) {
      done++;
      onProgress?.(done, total);

      const [modid, right = ''] = key.split(':');
      if (!modid || !right) continue;

      const candidates = right.includes('/')
        ? [`assets/${modid}/textures/${right}.png`]
        : [
            `assets/${modid}/textures/items/${right}.png`,
            `assets/${modid}/textures/blocks/${right}.png`
          ];

      if (value === '!') {
        // User-supplied: copy from the live output pack folder
        for (const path of candidates) {
          try {
            const fh = await this._fs.getFileHandleAtPath(outputPackHandle, path);
            zip.file(path, await this._fs.readFile(fh));

            try {
              const mcmetaFh = await this._fs.getFileHandleAtPath(outputPackHandle, path + '.mcmeta');
              zip.file(path + '.mcmeta', await this._fs.readFile(mcmetaFh));
            } catch {
              // No user-supplied mcmeta sibling — clear any stale mcmeta
              // left at this path from the bulk copy pass.
              zip.remove(path + '.mcmeta');
            }

            break;
          } catch { continue; }
        }
      } else if (value === '-') {
        // Revert to mod jar
        const modData = modIndex.get(modid);
        if (!modData) continue;
        for (const path of candidates) {
          if (modData.textures.has(path)) {
            try {
              zip.file(path, await this._jarScanner.extractTexture(modData.jarHandle, path));

              if (modData.textures.has(path + '.mcmeta')) {
                try {
                  const mcmetaBuffer = await this._jarScanner.extractTexture(modData.jarHandle, path + '.mcmeta');
                  zip.file(path + '.mcmeta', mcmetaBuffer);
                } catch (e) {
                  console.warn(`Pack build: failed to copy mcmeta for ${path} from mod jar`, e);
                }
              } else {
                zip.remove(path + '.mcmeta');
              }

              break;
            } catch { continue; }
          }
        }
      } else if (value) {
        // Explicit pack override
        const pack = rpackIndex.get(value);
        if (!pack) continue;
        const remaps = project.path_remaps?.[value] ?? {};
        for (const path of candidates) {
          const remapped = remaps[path] ?? path;
          if (pack.textures.has(remapped)) {
            try {
              zip.file(path, await this._rpackLoader.readTexture(pack, remapped));

              if (pack.textures.has(remapped + '.mcmeta')) {
                try {
                  zip.file(path + '.mcmeta', await this._rpackLoader.readTexture(pack, remapped + '.mcmeta'));
                } catch (e) {
                  console.warn(`Pack build: failed to copy mcmeta for ${path} from ${value}`, e);
                }
              } else {
                zip.remove(path + '.mcmeta');
              }

              break;
            } catch { continue; }
          }
        }
      }
    }

    // 5. Write pack_project.json
    zip.file('pack_project.json', JSON.stringify(project, null, 2));

    return await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  }

  /**
   * Live save: only refreshes pack_project.json inside the output folder.
   * Fast — does not re-process textures.
   */
  async saveProjectFile(project, outputPackHandle) {
    const json = JSON.stringify(project, null, 2);
    const buffer = new TextEncoder().encode(json).buffer;
    await this._fs.writeFile(outputPackHandle, 'pack_project.json', buffer);
  }
}
