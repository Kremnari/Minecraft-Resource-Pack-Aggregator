import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';
import { FileSystemService } from '../services/file-system';
import { JarScannerService } from '../services/jar-scanner';
import { RPackLoaderService } from '../services/rpack-loader';
import { PackBuilderService } from '../services/pack-builder';

// Dev convenience: if this file is sitting directly in the selected
// .minecraft folder, auto-load it as the vanilla jar without prompting.
const AUTO_VANILLA_JAR_NAME = 'minecraft-1.7.10-client.jar';

export class ProjectControls {
  store        = resolve(ProjectStore);
  _fs          = resolve(FileSystemService);
  _jarScanner  = resolve(JarScannerService);
  _rpackLoader = resolve(RPackLoaderService);
  _packBuilder = resolve(PackBuilderService);

  constructor() {
    window.pc = this;  // for debugging
  }

  autosaveOptions = [
    { label: '1 min',  value: 60_000 },
    { label: '5 min',  value: 300_000 },
    { label: '10 min', value: 600_000 },
    { label: '30 min', value: 1_800_000 },
  ];

  packFormatOptions = [
    { label: '1 (1.7.10)', value: 1 },
    { label: '3 (1.12.2)', value: 3 },
  ];

  mcVersionOptions = ['1.7.10', '1.12.2'];

  settingsModalOpen = false;
  isBuilding = false;

  openSettings() { this.settingsModalOpen = true; }
  closeSettings() { this.settingsModalOpen = false; }

  async loadMinecraftDir() {
    try {
      const handle = await this._fs.pickDirectory('minecraft', 'readwrite');
      this.store.minecraftDirHandle  = handle;
      this.store.modsHandle          = await this._fs.getSubDir(handle, 'mods');
      this.store.resourcepacksHandle = await this._fs.getSubDir(handle, 'resourcepacks');

      this.store.isLoading      = true;
      this.store.loadingMessage = 'Scanning for existing project...';

      await this._loadExistingProject();

      this.store.loadingMessage = 'Scanning mods...';
      this.store.modIndex = await this._jarScanner.scanMods(this.store.modsHandle);

      await this._tryAutoLoadVanillaJar(handle);

      this.store.loadingMessage = 'Scanning resource packs...';
      this.store.rpackIndex = await this._rpackLoader.scanRPackDir(
        this.store.resourcepacksHandle,
        this.store.outputPackHandle?.name ?? null
      );

      // Merge external rPack dirs
      for (const extHandle of this.store.externalRPackHandles) {
        const ext = await this._rpackLoader.scanRPackDir(extHandle);
        for (const [k, v] of ext) this.store.rpackIndex.set(k, v);
      }

      this.store.isLoading = false;
      this.store.bumpAtlasTick();
      this.store.startAutosave();
    } catch (e) {
      this.store.isLoading = false;
      if (e.name !== 'AbortError') {
        console.error('Failed to load .minecraft dir:', e);
        this.store.errorMessage = e.message;
      }
    }
  }

  async _loadExistingProject() {
    const entries = await this._fs.listEntries(this.store.resourcepacksHandle);
    for (const { handle } of entries) {
      if (handle.kind !== 'directory') continue;
      const project = await this._rpackLoader.tryLoadProjectFile(handle);
      if (project) {
        this.store.project        = project;
        this.store.outputPackHandle = handle;
        return;
      }
    }
  }

  async loadVanillaJar() {
    if (!this.store.minecraftDirHandle) return;
    try {
      const handle = await this._fs.pickFile('vanilla-jar', ['.jar']);
      await this._applyVanillaJar(handle.name, handle);
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('Failed to load vanilla jar:', e);
        this.store.errorMessage = e.message;
      }
    }
  }

  /** Silently loads AUTO_VANILLA_JAR_NAME if it's sitting in the base .minecraft folder. */
  async _tryAutoLoadVanillaJar(minecraftDirHandle) {
    try {
      const handle = await minecraftDirHandle.getFileHandle(AUTO_VANILLA_JAR_NAME);
      await this._applyVanillaJar(AUTO_VANILLA_JAR_NAME, handle);
    } catch {
      // not present — expected for most users, this is a dev convenience only
    }
  }

  async _applyVanillaJar(name, handle) {
    const scanned = await this._jarScanner.scanSingleJar(name, handle);
    for (const [k, v] of scanned) this.store.modIndex.set(k, v);
    this.store.vanillaJarHandle = handle;
    this.store.project.vanilla_jar_name = name;
    this.store.markDirty();
  }

  async createNewProject() {
    if (!this.store.resourcepacksHandle) return;
    const name = this.store.project.pack_meta.name?.trim() || 'CuratedPack';
    try {
      this.store.outputPackHandle = await this._fs.getSubDir(
        this.store.resourcepacksHandle, name, true
      );
      await this.store.save();
    } catch (e) {
      console.error('Failed to create project:', e);
      this.store.errorMessage = 'Failed to create project: ' + e.message;
    }
  }

  async save() {
    await this.store.save();
  }

  async buildAndExport() {
    if (!this.store.outputPackHandle || !this.store.resourcepacksHandle) return;
    this.isBuilding = true;
    try {
      this.store.isLoading      = true;
      this.store.loadingMessage = 'Building pack...';

      let lastUpdate = 0;
      const buffer = await this._packBuilder.buildZip(
        this.store.project,
        this.store.modIndex,
        this.store.rpackIndex,
        this.store.outputPackHandle,
        (done, total) => {
          // Throttle: this fires once per file, which would otherwise
          // hammer Aurelia's dirty-checking on a large pack.
          const now = performance.now();
          if (done < total && now - lastUpdate < 100) return;
          lastUpdate = now;
          this.store.loadingMessage = `Building pack... ${done} / ${total} files`;
        }
      );

      this.store.loadingMessage = 'Writing pack.zip...';
      const zipName = (this.store.project.pack_meta.name || 'CuratedPack').replace(/\s+/g, '_') + '.zip';
      await this._fs.writeFile(this.store.resourcepacksHandle, zipName, buffer);
      this.store.isLoading = false;
      alert(`Pack built: resourcepacks/${zipName}`);
    } catch (e) {
      this.store.isLoading = false;
      console.error('Build failed:', e);
      alert('Build failed: ' + e.message);
    } finally {
      this.isBuilding = false;
    }
  }
}
