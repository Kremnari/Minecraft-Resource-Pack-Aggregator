import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';

export class ModList {
  store = resolve(ProjectStore);

  get modStats() {
    const stats = [];
    for (const [modid, data] of this.store.modIndex) {
      let total = 0;
      let resolved = 0;
      let userSupplied = 0;

      for (const path of data.textures) {
        const key = this.store.assetKeyFromTexturePath(path);
        if (!key) continue;
        total++;
        const result = this.store.resolveAsset(key);
        if (result.source === 'rpack') resolved++;
        if (result.source === 'user')  { resolved++; userSupplied++; }
      }

      stats.push({ modid, jarName: data.jarName, total, resolved, userSupplied, unresolved: total - resolved });
    }
    return stats.sort((a, b) => a.modid.localeCompare(b.modid));
  }

  selectMod(modid) {
    this.store.selectedModId    = modid;
    this.store.selectedNavPath  = null;
    this.store.selectedAssetKey = null;
  }
}
