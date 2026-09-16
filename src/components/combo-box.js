import { bindable } from 'aurelia';

/**
 * Generic type-to-filter combobox. `dataList` accepts either plain strings
 * or `{ value, label }` objects (a string item `s` is treated as
 * `{ value: s, label: s }`) — the former suits fields where the typed text
 * IS the stored value (e.g. an asset key), the latter suits fields where a
 * human-readable label maps to an opaque stored value (e.g. an id).
 *
 * Free typing always commits directly to `value` (no "must pick from the
 * list" mode) — consumers that need to gracefully handle a `value` with no
 * matching `dataList` entry (e.g. a stale id) should do so themselves, the
 * same way a plain text input would require.
 *
 * Fires a bubbling native `change` event (matching a <select>'s semantics)
 * on selecting an item or on blur — not on every keystroke, so a consumer
 * driving an expensive operation off `change.trigger` isn't spammed.
 */
export class ComboBox {
  @bindable value = null;
  @bindable dataList = [];
  @bindable placeholder = '';

  filterText = '';
  open = false;
  highlightIndex = -1;

  // Captured via ref="rootEl" in the template — used to dispatch `change`
  // without guessing at an Aurelia DI token for the host element.
  rootEl = null;

  get normalizedList() {
    return (this.dataList ?? []).map(item =>
      typeof item === 'string' ? { value: item, label: item } : item
    );
  }

  get filteredList() {
    const query = this.filterText.trim().toLowerCase();
    const list = this.normalizedList;
    const matches = query ? list.filter(i => i.label.toLowerCase().includes(query)) : list;
    return matches.slice(0, 50);
  }

  bound() {
    this._syncFilterTextFromValue();
  }

  valueChanged() {
    this._syncFilterTextFromValue();
  }

  _syncFilterTextFromValue() {
    const match = this.normalizedList.find(i => i.value === this.value);
    this.filterText = match ? match.label : (this.value ?? '');
  }

  onFocus() {
    this.open = true;
    this.highlightIndex = -1;
  }

  onInput() {
    this.open = true;
    this.highlightIndex = -1;
    this.value = this.filterText || null;
  }

  onBlur() {
    this.open = false;
    this._fireChange();
  }

  onKeydown(event) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.open = true;
      this.highlightIndex = Math.min(this.highlightIndex + 1, this.filteredList.length - 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.highlightIndex = Math.max(this.highlightIndex - 1, 0);
    } else if (event.key === 'Enter') {
      if (this.open && this.highlightIndex >= 0 && this.filteredList[this.highlightIndex]) {
        event.preventDefault();
        this.selectItem(this.filteredList[this.highlightIndex]);
      }
    } else if (event.key === 'Escape') {
      this.open = false;
      this.highlightIndex = -1;
    }
  }

  /** mousedown (not click) so this fires before the input's blur. */
  selectItem(item, event) {
    event?.preventDefault();
    this.value = item.value;
    this.filterText = item.label;
    this.open = false;
    this.highlightIndex = -1;
    this._fireChange();
  }

  _fireChange() {
    this.rootEl?.dispatchEvent(new CustomEvent('change', { bubbles: true }));
  }
}
