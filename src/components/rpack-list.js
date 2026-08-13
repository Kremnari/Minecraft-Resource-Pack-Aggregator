import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';

export class RpackList {
  store = resolve(ProjectStore);

  // Drag-to-reorder state
  _dragIndex = null;

  // ── Resizable ordered-list panel ────────────────────────────────────
  orderedListHeight = 220;  // px
  _resizing = false;
  _resizeStartY = 0;
  _resizeStartHeight = 0;
  _onResizeMove = null;
  _onResizeUp = null;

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

  // ── Resizable divider ────────────────────────────────────────────────

  startResize(event) {
    event.preventDefault();
    this._resizing = true;
    this._resizeStartY = event.clientY;
    this._resizeStartHeight = this.orderedListHeight;

    this._onResizeMove = (e) => {
      if (!this._resizing) return;
      const delta = e.clientY - this._resizeStartY;
      const next = this._resizeStartHeight + delta;
      const max = Math.max(120, window.innerHeight - 200);
      this.orderedListHeight = Math.max(80, Math.min(next, max));
    };
    this._onResizeUp = () => {
      this._resizing = false;
      window.removeEventListener('mousemove', this._onResizeMove);
      window.removeEventListener('mouseup', this._onResizeUp);
      this._onResizeMove = null;
      this._onResizeUp = null;
    };

    window.addEventListener('mousemove', this._onResizeMove);
    window.addEventListener('mouseup', this._onResizeUp);
  }

  detached() {
    if (this._onResizeMove) window.removeEventListener('mousemove', this._onResizeMove);
    if (this._onResizeUp) window.removeEventListener('mouseup', this._onResizeUp);
    this._onResizeMove = null;
    this._onResizeUp = null;
    this._resizing = false;
  }
}
