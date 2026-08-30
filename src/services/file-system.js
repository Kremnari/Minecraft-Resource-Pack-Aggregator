import { singleton } from 'aurelia';

@singleton()
export class FileSystemService {

  // WeakMap<rootDirHandle, Map<dirPath, DirectoryHandle>> — resolved
  // subdirectory handles cached per root, so repeated nested lookups
  // (e.g. every icon panel open checking for a user-supplied texture in
  // the output pack) don't re-walk the same directory chain each time.
  // Keyed by the root handle itself, so picking a new directory naturally
  // invalidates the old cache — the old handle (and its cache entries)
  // just becomes unreachable.
  _dirCache = new WeakMap();

  async _resolveDir(rootDirHandle, dirParts, { create = false } = {}) {
    if (dirParts.length === 0) return rootDirHandle;

    let cache = this._dirCache.get(rootDirHandle);
    if (!cache) {
      cache = new Map();
      this._dirCache.set(rootDirHandle, cache);
    }

    let current = rootDirHandle;
    let builtPath = '';
    for (const part of dirParts) {
      builtPath = builtPath ? `${builtPath}/${part}` : part;
      const cached = cache.get(builtPath);
      if (cached) {
        current = cached;
        continue;
      }
      current = await current.getDirectoryHandle(part, { create });
      cache.set(builtPath, current);
    }
    return current;
  }

  /** Resolve a file handle at a relative path inside a DirectoryHandle, caching intermediate directory handles per root. */
  async getFileHandleAtPath(rootDirHandle, path, { create = false } = {}) {
    const parts = path.split('/');
    const fileName = parts.pop();
    const dir = await this._resolveDir(rootDirHandle, parts, { create });
    return await dir.getFileHandle(fileName, { create });
  }

  /** Prompt user to select a directory */
  async pickDirectory(id, mode = 'read') {
    return await window.showDirectoryPicker({ id, mode, startIn: 'documents' });
  }

  /** Prompt user to select a single file, optionally restricted to given extensions */
  async pickFile(id, extensions = []) {
    const [handle] = await window.showOpenFilePicker({
      id,
      multiple: false,
      types: extensions.length
        ? [{ description: extensions.join(', '), accept: { 'application/octet-stream': extensions } }]
        : undefined
    });
    return handle;
  }

  /** Prompt user to pick a save target, optionally restricted to given extensions */
  async pickSaveFile(id, suggestedName, extensions = []) {
    return await window.showSaveFilePicker({
      id,
      suggestedName,
      types: extensions.length
        ? [{ description: extensions.join(', '), accept: { 'application/octet-stream': extensions } }]
        : undefined
    });
  }

  /** Walk a DirectoryHandle recursively, yielding { path, handle } for each file */
  async *walkDirectory(dirHandle, prefix = '') {
    for await (const [name, handle] of dirHandle.entries()) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === 'file') {
        yield { path, handle };
      } else if (handle.kind === 'directory') {
        yield* this.walkDirectory(handle, path);
      }
    }
  }

  /** Read a file handle as ArrayBuffer */
  async readFile(fileHandle) {
    const file = await fileHandle.getFile();
    return await file.arrayBuffer();
  }

  /** Write bytes to a relative path inside a DirectoryHandle (creates dirs as needed) */
  async writeFile(dirHandle, path, arrayBuffer) {
    const fileHandle = await this.getFileHandleAtPath(dirHandle, path, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(arrayBuffer);
    await writable.close();
  }

  /** Get a child DirectoryHandle by name, optionally creating it */
  async getSubDir(dirHandle, name, create = false) {
    return await dirHandle.getDirectoryHandle(name, { create });
  }

  /** List immediate children of a DirectoryHandle */
  async listEntries(dirHandle) {
    const entries = [];
    for await (const [name, handle] of dirHandle.entries()) {
      entries.push({ name, handle, kind: handle.kind });
    }
    return entries;
  }

  /** Read a file as text */
  async readText(fileHandle) {
    const buffer = await this.readFile(fileHandle);
    return new TextDecoder().decode(buffer);
  }
}
