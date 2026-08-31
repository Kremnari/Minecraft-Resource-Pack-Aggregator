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

  _clientId = null;
  isRunning = false;
  progressText = '';
  _closeWs = null;
  outputImage = null;   // { filename, subfolder, type } once available
  outputImageUrl = null;   // object URL for <img src>

  attached() {
    this._clientId = crypto.randomUUID();
  }

  detached() {
    this._closeWs?.();
    if (this.outputImageUrl) URL.revokeObjectURL(this.outputImageUrl);
  }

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

  // ── Run / progress tracking ───────────────────────────────────────────

  async run() {
    const entry = this.workflowFiles.find(w => w.name === this.selectedWorkflowName);
    if (!entry) return;
    if (!this.serverUrl) {
      this.errorMessage = 'Set a Server URL before running a workflow.';
      return;
    }

    this.errorMessage = '';
    this.outputImage = null;
    this.isRunning = true;
    this.progressText = 'Queuing...';

    try {
      const paramValues = {};
      for (const p of this.exposedParams) paramValues[`${p.title}.${p.inputKey}`] = p.value;
      const finalPrompt = this._client.applyParams(entry.promptJson, paramValues);

      const promptId = await this._client.queuePrompt(this.serverUrl, finalPrompt, this._clientId);
      this.progressText = `Queued (${promptId})`;

      this._closeWs?.();
      this._closeWs = this._client.watchProgress(this.serverUrl, this._clientId, (ev) => this._onProgressEvent(ev, promptId));
    } catch (e) {
      console.error('ComfyUI run failed:', e);
      this.errorMessage = e.message;
      this.isRunning = false;
    }
  }

  async _onProgressEvent(ev, promptId) {
    if (ev.type === 'connection_error') {
      this.errorMessage = 'Lost connection to ComfyUI websocket.';
      this.isRunning = false;
      return;
    }
    if (ev.type === 'status') {
      this.progressText = 'Connected, waiting for job...';
      return;
    }
    if (ev.type === 'progress_state' && ev.data?.prompt_id === promptId) {
      const nodes = ev.data.nodes ?? {};
      const running = Object.values(nodes).find(n => n.state === 'running');
      if (running) {
        this.progressText = `Running node ${running.node_id}: ${running.value}/${running.max}`;
      }
      return;
    }
    if (ev.type === 'executed' && ev.data?.prompt_id === promptId) {
      const images = ev.data.output?.images;
      if (images?.length) {
        this.outputImage = images[0];
        try {
          await this._loadOutputImagePreview();
        } catch (e) {
          console.error('Failed to fetch ComfyUI output image:', e);
          this.errorMessage = e.message;
        }
      }
      this.isRunning = false;
      this.progressText = 'Done';
      this._closeWs?.();
    }
    if (ev.type === 'execution_error' && ev.data?.prompt_id === promptId) {
      this.errorMessage = ev.data.exception_message ?? 'ComfyUI reported an execution error.';
      this.isRunning = false;
      this._closeWs?.();
    }
  }

  async _loadOutputImagePreview() {
    if (this.outputImageUrl) URL.revokeObjectURL(this.outputImageUrl);
    const blob = await this._client.fetchOutputImage(
      this.serverUrl, this.outputImage.filename, this.outputImage.subfolder, this.outputImage.type
    );
    this.outputImageUrl = URL.createObjectURL(blob);
    this._outputBlob = blob;
  }

  async saveOutputToDisk() {
    if (!this._outputBlob) return;
    try {
      const handle = await this._fs.pickSaveFile('comfyui-output', this.outputImage.filename, ['.png']);
      const writable = await handle.createWritable();
      await writable.write(this._outputBlob);
      await writable.close();
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('Failed to save ComfyUI output:', e);
        this.errorMessage = e.message;
      }
    }
  }
}
