import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';

const METHOD_OPTIONS = ['ctm_compact', 'ctm', 'horizontal', 'vertical', 'top', 'fixed'];
const CONNECT_OPTIONS = ['', 'block', 'tile', 'material', 'list'];

function emptyForm() {
  return {
    name: '',
    method: 'ctm_compact',
    connect: '',
    connectMetadata: '',
    abuttingMetadata: '',
    renderLayer: 0,
    tiles: '',
    weight: null,
    textureRef: null
  };
}

export class CtmProperties {
  store = resolve(ProjectStore);

  methodOptions  = METHOD_OPTIONS;
  connectOptions = CONNECT_OPTIONS;

  activeList = 'custom';  // 'custom' | 'included'
  editingId  = null;
  form       = emptyForm();

  matchBlocksText    = '';
  connectBlocksText  = '';
  abuttingBlocksText = '';

  constructor() {
    window.ctmProperties = this;  // for debugging
  }

  get errors() {
    return this.store.validateCtmProperties(this._normalizedForm());
  }

  /**
   * True when form.textureRef holds an id that no longer matches any
   * store.ctmTextures entry — e.g. the referenced composite was deleted
   * from ctm-combine after this properties entry (or the in-progress edit)
   * picked it up. removeCtmTexture() nulls textureRef on every *saved*
   * ctm_properties entry when its composite is removed, but an entry
   * currently being edited holds its own local copy of the field that
   * isn't touched by that store-side cleanup — so the select can still be
   * left pointing at a dead id while editing. Same class of gap as
   * ctm-combine's baseKeyMissing/connectKeyMissing.
   */
  get textureRefMissing() {
    return !!this.form.textureRef && !this.store.ctmTextures.some(t => t.id === this.form.textureRef);
  }

  /** { value, label } pairs for combo-box's data-list — id is the stored value, name is what's typed/shown. */
  get ctmTextureOptions() {
    return this.store.ctmTextures.map(t => ({ value: t.id, label: t.name }));
  }

  errorFor(field) {
    return this.errors.find(e => e.field === field)?.message ?? null;
  }

  setList(list) {
    this.activeList = list;
  }

  summaryFor(entry) {
    const count = entry.matchBlocks?.length ?? 0;
    return `${count} block${count === 1 ? '' : 's'} · ${entry.connect || 'connect=block'}`;
  }

  clearTextureRef() {
    this.form.textureRef = null;
  }

  _splitLines(text) {
    return text.split('\n').map(s => s.trim()).filter(Boolean);
  }

  _normalizedForm() {
    return {
      ...this.form,
      matchBlocks: this._splitLines(this.matchBlocksText),
      connectBlocks: this._splitLines(this.connectBlocksText),
      abuttingBlocks: this._splitLines(this.abuttingBlocksText),
      // Plain value.bind on <input type="number"> always reads/writes the DOM
      // .value as a string — coerce back to a real number here so persisted
      // data matches the schema. (value-as-number.bind was considered, but
      // it turns an empty input into NaN rather than null/'', which breaks
      // validateCtmProperties's empty/untouched weight guard.)
      renderLayer: this.form.renderLayer === '' ? 0 : Number(this.form.renderLayer),
      weight: this.form.weight === '' || this.form.weight === null ? null : Number(this.form.weight)
    };
  }

  startNew() {
    this.editingId = null;
    this.form = emptyForm();
    this.matchBlocksText = '';
    this.connectBlocksText = '';
    this.abuttingBlocksText = '';
  }

  edit(entry) {
    this.editingId = entry.id;
    const fields = { ...entry };
    delete fields.id;
    this.form = { ...emptyForm(), ...fields };
    this.matchBlocksText = (entry.matchBlocks ?? []).join('\n');
    this.connectBlocksText = (entry.connectBlocks ?? []).join('\n');
    this.abuttingBlocksText = (entry.abuttingBlocks ?? []).join('\n');
  }

  save() {
    const normalized = this._normalizedForm();
    if (this.store.validateCtmProperties(normalized).length) return;
    if (this.editingId) {
      this.store.updateCtmProperties(this.editingId, normalized);
    } else {
      this.store.addCtmProperties(normalized);
    }
    this.startNew();
  }

  remove(id) {
    this.store.removeCtmProperties(id);
    if (this.editingId === id) this.startNew();
  }
}
