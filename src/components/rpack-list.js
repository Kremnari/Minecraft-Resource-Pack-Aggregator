import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';
import { FileSystemService } from '../services/file-system';
import { RPackLoaderService } from '../services/rpack-loader';

export class RpackList {
  store        = resolve(ProjectStore);
  _fs          = resolve(FileSystemService);
  _rpackLoader = resolve(RPackLoaderService);

  // Drag-to-reorder state
  _dragIndex = null;

  // ── Modal ────────────────────────────────────────────────────────────
  modalOpen = false;

  openModal() {
    this.modalOpen = true;
    this.store.atlasPaused = true;
  }

  closeModal() {
    this.modalOpen = false;
    this.store.atlasPaused = false;
    this.store.bumpAtlasTick();
  }

  async addExternalRPackDir() {
    try {
      const handle = await this._fs.pickDirectory('external-rpack', 'read');
      this.store.externalRPackHandles = [...this.store.externalRPackHandles, handle];
      if (!this.store.project.external_rpack_dirs.includes(handle.name)) {
        this.store.project.external_rpack_dirs = [...this.store.project.external_rpack_dirs, handle.name];
      }
      if (this.store.resourcepacksHandle) {
        const ext = await this._rpackLoader.scanRPackDir(handle);
        for (const [k, v] of ext) this.store.rpackIndex.set(k, v);
        this.store.markDirty();
      }
    } catch (e) {
      if (e.name !== 'AbortError') console.error('Failed to add external rPack dir:', e);
    }
  }

  get orderedPacks() {
    return this.store.project.rpack_order.map((name, i) => ({
      name,
      priority: this.store.project.rpack_order.length - i,  // last = highest
      isOutput: name === this.store.outputPackHandle?.name,
      hasSelectedMod: this.packHasSelectedMod(name),
      hasSelectedImage: this.packHasSelectedImage(name),
      hasOrphanedPaths: this.packHasOrphanedPaths(name),
      hasPBR: this.packHasPBR(name)
    }));
  }

  get availablePacks() {
    const inOrder = new Set(this.store.project.rpack_order);
    const result = [];
    for (const name of this.store.rpackIndex.keys()) {
      if (!inOrder.has(name) && name !== this.store.outputPackHandle?.name) {
        result.push({
          name,
          hasSelectedMod: this.packHasSelectedMod(name),
          hasSelectedImage: this.packHasSelectedImage(name),
          hasOrphanedPaths: this.packHasOrphanedPaths(name),
          hasPBR: this.packHasPBR(name)
        });
      }
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }

  packHasSelectedMod(packName) {
    const modid = this.store.selectedModId;
    if (!modid) return false;
    const pack = this.store.rpackIndex.get(packName);
    if (!pack) return false;

    const prefix = `assets/${modid}/`;
    for (const path of pack.textures.keys()) {
      if (path.startsWith(prefix)) return true;
    }
    return false;
  }

  /**
   * True if this pack has item/block .png paths under the selected mod's
   * namespace that don't match any path the mod jar currently declares
   * (after applying this pack's existing remaps) — i.e. paths that look
   * like they were authored against an older/different layout of the mod
   * and likely need a path remap.
   */
  packHasOrphanedPaths(packName) {
    const modid = this.store.selectedModId;
    if (!modid) return false;
    const pack = this.store.rpackIndex.get(packName);
    if (!pack) return false;
    const modData = this.store.modIndex.get(modid);
    if (!modData) return false;

    const prefix = `assets/${modid}/textures/`;
    const remaps = this.store.project.path_remaps?.[packName] ?? {};

    for (const path of pack.textures.keys()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (!rest.endsWith('.png')) continue;

      const destPath = remaps[path] ?? path;
      if (!modData.textures.has(destPath)) return true;
    }
    return false;
  }

  /**
   * True if this pack has at least one texture under the selected mod's
   * namespace with a LabPBR normal (_n) and/or specular (_s) companion
   * map alongside it.
   */
  packHasPBR(packName) {
    const modid = this.store.selectedModId;
    if (!modid) return false;
    const pack = this.store.rpackIndex.get(packName);
    if (!pack) return false;

    const prefix = `assets/${modid}/textures/`;
    for (const path of pack.textures.keys()) {
      if (!path.startsWith(prefix) || !path.endsWith('.png')) continue;
      if (path.endsWith('_n.png') || path.endsWith('_s.png')) continue;  // skip companions themselves

      const pbr = this.store.labPBRCompanions(pack.textures, path);
      if (pbr.n || pbr.s) return true;
    }
    return false;
  }

  packHasSelectedImage(packName) {
    const key = this.store.selectedAssetKey;
    if (!key) return false;
    const pack = this.store.rpackIndex.get(packName);
    if (!pack) return false;

    for (const path of this.store.assetKeyToTexturePathCandidates(key)) {
      const remapped = this.store._applyRemap(packName, path);
      if (pack.textures.has(remapped)) return true;
    }
    return false;
  }

  addToOrder(packName) {
    this.store.project.rpack_order = [packName, ...this.store.project.rpack_order];
    this.store.markDirty();
  }

  removeFromOrder(packName) {
    this.store.project.rpack_order = this.store.project.rpack_order.filter(p => p !== packName);
    this.store.markDirty();
  }

  // ── Drag to reorder ───────────────────────────────────────────────────

  dragStart(event, index) {
    this._dragIndex = index;
    event.dataTransfer.effectAllowed = 'move';
  }

  dragOver(event) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  }

  drop(event, targetIndex) {
    event.preventDefault();
    if (this._dragIndex === null || this._dragIndex === targetIndex) return;

    const order = [...this.store.project.rpack_order];
    const [moved] = order.splice(this._dragIndex, 1);
    order.splice(targetIndex, 0, moved);
    this.store.project.rpack_order = order;
    this._dragIndex = null;
    this.store.markDirty();
  }

  dragEnd() {
    this._dragIndex = null;
  }

  // ── Path remaps ───────────────────────────────────────────────────────

  expandedPack = null;

  toggleRemaps(packName) {
    this.expandedPack = this.expandedPack === packName ? null : packName;
  }

  getRemaps(packName) {
    const remaps = this.store.project.path_remaps?.[packName] ?? {};
    return Object.entries(remaps).map(([from, to]) => ({ from, to }));
  }

  addRemap(packName) {
    const from = prompt('Old path (e.g. assets/mod/textures/items/foo.png):');
    if (!from) return;
    const to = prompt('New path:');
    if (!to) return;
    this.store.setPathRemap(packName, from, to);
  }

  removeRemap(packName, fromPath) {
    this.store.setPathRemap(packName, fromPath, null);
  }
}
