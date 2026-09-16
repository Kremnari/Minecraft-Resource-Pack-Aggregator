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
 * Fires a bubbling `CustomEvent('change', ...)` (matching a <select>'s
 * semantics) on selecting an item, or on blur only if `value` actually
 * changed since the field was focused — not on every keystroke, and not
 * redundantly on every blur, so a consumer driving an expensive operation
 * off `change.trigger` isn't spammed.
 */
export class ComboBox {
  @bindable value = null;
  @bindable dataList = [];
  @bindable placeholder = '';

  filterText = '';
  open = false;
  highlightIndex = -1;

  // Snapshot of `value` when the field was focused, so onBlur only fires
  // `change` if it actually differs — mirroring a native input/select,
  // which doesn't fire `change` on a blur that didn't change anything.
  _valueAtFocus = null;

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

  /** Refresh the displayed label if the option list changes after `value` was already set (e.g. a composite gets renamed while this field isn't focused). */
  dataListChanged() {
    this._syncFilterTextFromValue();
  }

  _syncFilterTextFromValue() {
    const match = this.normalizedList.find(i => i.value === this.value);
    this.filterText = match ? match.label : (this.value ?? '');
  }

  onFocus() {
    this.open = true;
    this.highlightIndex = -1;
    this._valueAtFocus = this.value;
  }

  onInput() {
    this.open = true;
    this.highlightIndex = -1;
    this.value = this.filterText || null;
  }

  onBlur() {
    this.open = false;
    if (this.value !== this._valueAtFocus) this._fireChange();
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
    // Mark this commit as already accounted for, so the blur that follows
    // a mousedown-selection (the input still loses focus right after)
    // doesn't fire a second, redundant `change` for the same value.
    this._valueAtFocus = this.value;
    this._fireChange();
  }

  _fireChange() {
    this.rootEl?.dispatchEvent(new CustomEvent('change', { bubbles: true }));
  }
}
