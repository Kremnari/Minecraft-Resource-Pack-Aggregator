import { resolve } from 'aurelia';
import { ProjectStore } from '../services/project-store';

const CTM_COLUMNS = [
  { key: 'standard', label: 'Standard' },
  { key: 'full', label: 'Full (0)' },
  { key: 'empty', label: 'Empty (1)' },
  { key: 'vert', label: 'Vert (2)' },
  { key: 'horiz', label: 'Horiz (3)' },
  { key: 'corners', label: 'Corners (4)' },
];

const MAP_ROWS = [
  { key: 'diffuse', label: 'Diffuse' },
  { key: 'normal', label: 'Normal' },
  { key: 'specular', label: 'Specular' },
];

export class IconEditor {
  store = resolve(ProjectStore);

  activeView = 'preview';
  ctmColumns = CTM_COLUMNS;
  mapRows = MAP_ROWS;

  setView(view) {
    this.activeView = view;
  }
}
