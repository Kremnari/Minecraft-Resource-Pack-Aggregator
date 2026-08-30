import { singleton } from 'aurelia';

const EDITOR_FORMAT_MARKERS = ['nodes', 'links', 'groups'];

@singleton()
export class ComfyUIClient {

  /**
   * Parses and validates a ComfyUI API-format workflow export (the flat
   * { node_id: { class_type, inputs } } shape ComfyUI's "Export (API)"
   * produces). Throws a descriptive Error for editor-format input (plain
   * "Save", which has top-level nodes/links/groups arrays instead) so
   * callers can skip/flag such files rather than crash.
   */
  parseWorkflowFile(jsonText) {
    let data;
    try {
      data = JSON.parse(jsonText);
    } catch (e) {
      throw new Error(`Not valid JSON: ${e.message}`);
    }

    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Not a ComfyUI API-format workflow (expected a JSON object)');
    }

    if (EDITOR_FORMAT_MARKERS.some(k => k in data)) {
      throw new Error('This is an editor-format workflow (has nodes/links/groups) — use ComfyUI\'s "Export (API)" option, not "Save"');
    }

    for (const [nodeId, node] of Object.entries(data)) {
      if (!node || typeof node !== 'object' || typeof node.class_type !== 'string' ||
          typeof node.inputs !== 'object' || node.inputs === null || Array.isArray(node.inputs)) {
        throw new Error(`Not a ComfyUI API-format workflow (node "${nodeId}" is missing class_type/inputs)`);
      }
    }

    return data;
  }

  /**
   * Scans a parsed API-format prompt for _meta.title-tagged nodes and
   * returns one descriptor per LITERAL (non-link) input on each such node.
   * ComfyUI API format encodes each input as either a literal value or a
   * link — a 2-element [sourceNodeId, outputIndex] array wiring in another
   * node's output. Link inputs are never exposed here.
   */
  extractExposedParams(promptJson) {
    const params = [];
    const seenTitles = new Set();

    for (const [nodeId, node] of Object.entries(promptJson)) {
      const title = node._meta?.title;
      if (!title) continue;

      if (seenTitles.has(title)) {
        console.warn(`comfyui-client: duplicate node title "${title}" (node ${nodeId}) — skipped, only the first is exposed`);
        continue;
      }
      seenTitles.add(title);

      for (const [inputKey, value] of Object.entries(node.inputs)) {
        if (Array.isArray(value)) continue;  // link input — never exposed

        let type = 'text';
        if (node.class_type === 'LoadImage' && inputKey === 'image') {
          type = 'image';
        } else if (typeof value === 'number') {
          type = 'number';
        }

        params.push({ title, nodeId, inputKey, currentValue: value, type });
      }
    }

    return params;
  }

  /**
   * Returns a deep copy of promptJson with paramValues
   * ({ "<title>.<inputKey>": value }) applied by title+inputKey. Link
   * inputs are never targets here (extractExposedParams never produces
   * keys for them), so this never overwrites a graph wire.
   */
  applyParams(promptJson, paramValues) {
    const copy = JSON.parse(JSON.stringify(promptJson));
    const titleToNodeId = new Map();
    for (const [nodeId, node] of Object.entries(copy)) {
      const title = node._meta?.title;
      if (title && !titleToNodeId.has(title)) titleToNodeId.set(title, nodeId);
    }

    for (const [key, value] of Object.entries(paramValues)) {
      const dot = key.indexOf('.');
      if (dot === -1) continue;
      const title = key.slice(0, dot);
      const inputKey = key.slice(dot + 1);
      const nodeId = titleToNodeId.get(title);
      if (nodeId === undefined) continue;
      copy[nodeId].inputs[inputKey] = value;
    }

    return copy;
  }
}
