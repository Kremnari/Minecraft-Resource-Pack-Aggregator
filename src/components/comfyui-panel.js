import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';
import { FileSystemService } from '../services/file-system';
import { ComfyUIClient } from '../services/comfyui-client';

export class ComfyuiPanel {
  store   = resolve(ProjectStore);
  _fs     = resolve(FileSystemService);
  _client = resolve(ComfyUIClient);

  workflowFiles = [];          // [{ name, promptJson, error }]
  selectedWorkflowName = null;
  exposedParams = [];          // [{ title, nodeId, inputKey, currentValue, type, value }]
  errorMessage = '';

  get serverUrl() {
    return this.store.project.comfyui?.server_url ?? '';
  }

  set serverUrl(value) {
    this.store.project.comfyui ??= { server_url: '', workflow_dir_name: null, workflow_params: {} };
    this.store.project.comfyui.server_url = value;
    this.store.markDirty();
  }

  get workflowDirName() {
    return this.store.project.comfyui?.workflow_dir_name ?? null;
  }

  async pickWorkflowFolder() {
    this.errorMessage = '';
    try {
      const handle = await this._fs.pickDirectory('comfyui-workflows', 'read');
      this.store.comfyuiWorkflowDirHandle = handle;
      this.store.project.comfyui ??= { server_url: '', workflow_dir_name: null, workflow_params: {} };
      this.store.project.comfyui.workflow_dir_name = handle.name;
      this.store.markDirty();
      await this._loadWorkflowFiles();
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('Failed to pick ComfyUI workflow folder:', e);
        this.errorMessage = e.message;
      }
    }
  }

  async _loadWorkflowFiles() {
    const dir = this.store.comfyuiWorkflowDirHandle;
    if (!dir) return;

    const files = [];
    for await (const { path, handle } of this._fs.walkDirectory(dir)) {
      if (!path.endsWith('.json')) continue;
      const text = await this._fs.readText(handle);
      try {
        const promptJson = this._client.parseWorkflowFile(text);
        files.push({ name: path, promptJson, error: null });
      } catch (e) {
        files.push({ name: path, promptJson: null, error: e.message });
      }
    }
    this.workflowFiles = files.sort((a, b) => a.name.localeCompare(b.name));
  }

  selectWorkflow(name) {
    const entry = this.workflowFiles.find(w => w.name === name);
    if (!entry || entry.error) return;
    this.selectedWorkflowName = name;

    const saved = this.store.project.comfyui?.workflow_params?.[name] ?? {};
    const params = this._client.extractExposedParams(entry.promptJson);
    for (const p of params) {
      const key = `${p.title}.${p.inputKey}`;
      p.value = key in saved ? saved[key] : p.currentValue;
    }
    this.exposedParams = params;
  }

  saveParamValue(p) {
    const name = this.selectedWorkflowName;
    if (p.type === 'number') p.value = Number(p.value);
    this.store.project.comfyui ??= { server_url: '', workflow_dir_name: null, workflow_params: {} };
    this.store.project.comfyui.workflow_params[name] ??= {};
    this.store.project.comfyui.workflow_params[name][`${p.title}.${p.inputKey}`] = p.value;
    this.store.markDirty();
  }

  // ── Drop zone for image-typed params ──────────────────────────────────

  imageDragOverKey = null;   // `${title}.${inputKey}` of the field currently being dragged over

  paramDragover(event, p) {
    event.preventDefault();
    this.imageDragOverKey = `${p.title}.${p.inputKey}`;
  }

  paramDragleave() {
    this.imageDragOverKey = null;
  }

  async paramDrop(event, p) {
    event.preventDefault();
    this.imageDragOverKey = null;
    const file = event.dataTransfer.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;
    await this._uploadParamImage(p, file);
  }

  async _uploadParamImage(p, file) {
    this.errorMessage = '';
    const serverUrl = this.serverUrl;
    if (!serverUrl) {
      this.errorMessage = 'Set a Server URL before uploading an image.';
      return;
    }
    try {
      const uploadedName = await this._client.uploadImage(serverUrl, file, file.name);
      p.value = uploadedName;
      this.saveParamValue(p);
    } catch (e) {
      console.error('Failed to upload image to ComfyUI:', e);
      this.errorMessage = e.message;
    }
  }
}
