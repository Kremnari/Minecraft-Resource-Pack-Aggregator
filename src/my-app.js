import { resolve } from 'aurelia';
import { ProjectStore } from './services/project-store';

export class MyApp {
  store = resolve(ProjectStore);
}
