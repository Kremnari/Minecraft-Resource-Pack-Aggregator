import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';
import { AtlasAuditService } from '../services/atlas-audit';

export class AtlasAudit {
  store  = resolve(ProjectStore);
  _audit = resolve(AtlasAuditService);

  hasScanned = false;
  isScanning = false;
  result     = null;  // { blocks, items }
  modalOpen  = false;
  _lastTick  = null;

  constructor() {
    window.atlasAudit = this;  // for debugging
  }

  /**
   * Side-effecting watcher called from the template with store.atlasTick —
   * fires a background rescan when something resolution-relevant changed
   * since the last scan. Always returns true so it's safe to AND into an
   * if.bind without hiding anything.
   */
  watchTick(tick) {
    if (this.store.atlasPaused) return true;
    if (this.hasScanned && tick !== this._lastTick && !this.isScanning) {
      this._lastTick = tick;
      void this._runScan();
    }
    return true;
  }

  async scanNow() {
    this._lastTick = this.store.atlasTick;
    await this._runScan();
  }

  async rescan() {
    this._audit.reset();
    this._lastTick = this.store.atlasTick;
    await this._runScan();
  }

  async _runScan() {
    if (this.isScanning) return;
    this.isScanning = true;
    try {
      this.result = await this._audit.scan(partial => { this.result = partial; });
      this.hasScanned = true;
    } finally {
      this.isScanning = false;
    }
  }

  openModal() { this.modalOpen = true; }
  closeModal() { this.modalOpen = false; }

  formatPct(pct) { return `${Math.round(pct)}%`; }

  formatArea(area) { return Math.round(area).toLocaleString(); }

  tierLabel(tier) { return tier >= 1024 ? `${tier / 1024}k` : `${tier}`; }

  tierLabelFull(tier) { return `${tier}×${tier}`; }

  clampPct(pct) { return Math.min(100, pct); }

  pctClass(pct) {
    if (pct >= 95) return 'bg-red-800 text-red-100';
    if (pct >= 75) return 'bg-amber-800 text-amber-100';
    return 'bg-green-800 text-green-100';
  }

  sizeRows(bucket) {
    if (!bucket) return [];
    return [...bucket.sizeCounts.entries()]
      .map(([sizeKey, count]) => {
        const [w, h] = sizeKey.split('x').map(Number);
        const pixelArea = w * h;
        return { sizeKey, count, pixelArea, totalAreaForSize: pixelArea * count };
      })
      .sort((a, b) => a.pixelArea - b.pixelArea);
  }

  areaSharePct(row, bucket) {
    if (!bucket?.totalArea) return 0;
    return Math.round((row.totalAreaForSize / bucket.totalArea) * 100);
  }
}
