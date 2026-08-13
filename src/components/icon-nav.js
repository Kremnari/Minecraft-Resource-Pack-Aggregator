import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';

export class IconNav {
  store = resolve(ProjectStore);

  get rootPath() {
    const modid = this.store.selectedModId;
    return modid ? `assets/${modid}/textures` : null;
  }

  get currentFolderPath() {
    const root = this.rootPath;
    if (!root) return null;
    const selected = this.store.selectedNavPath;
    if (selected && selected.startsWith(`${root}/`)) return selected;
    return root;
  }

  get currentFolderLabel() {
    const root = this.rootPath;
    const current = this.currentFolderPath;
    if (!root || !current) return '';
    if (current === root) return 'textures/';
    return `${current.slice(root.length + 1)}/`;
  }

  get canGoUp() {
    const root = this.rootPath;
    const current = this.currentFolderPath;
    return Boolean(root && current && current !== root);
  }

  get childFolders() {
    const modid = this.store.selectedModId;
    if (!modid) return [];

    const modData = this.store.modIndex.get(modid);
    if (!modData) return [];

    const root = this.rootPath;
    const current = this.currentFolderPath;
    if (!root || !current) return [];

    const folders = new Set();
    for (const fullPath of modData.textures) {
      const match = fullPath.match(/^assets\/[^/]+\/textures\/.+\.png$/);
      if (!match) continue;

      let dir = fullPath.slice(0, fullPath.lastIndexOf('/'));
      while (dir.startsWith(`${root}/`)) {
        folders.add(dir);
        const next = dir.slice(0, dir.lastIndexOf('/'));
        if (next === dir) break;
        dir = next;
      }
    }

    const children = [];
    for (const folderPath of folders) {
      const parent = folderPath.slice(0, folderPath.lastIndexOf('/'));
      if (parent !== current) continue;
      const label = folderPath.slice(folderPath.lastIndexOf('/') + 1);
      children.push({ path: folderPath, label, imageCount: this._folderImageCount(modData, folderPath) });
    }

    return children.sort((a, b) => a.label.localeCompare(b.label));
  }

  _folderImageCount(modData, folderPath) {
    let count = 0;
    for (const texturePath of modData.textures) {
      if (!texturePath.endsWith('.png')) continue;
      if (texturePath.startsWith(`${folderPath}/`)) count++;
    }
    return count;
  }

  enterFolder(path) {
    this.store.selectedNavPath = path;
    this.store.selectedAssetKey = null;
  }

  goUp() {
    if (!this.canGoUp) return;
    const current = this.currentFolderPath;
    const parent = current.slice(0, current.lastIndexOf('/'));
    this.store.selectedNavPath = parent;
    this.store.selectedAssetKey = null;
  }
}
