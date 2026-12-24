import { STANDARD } from './ink.js';
const KEY = 'noteringar-settings';
export const settings = {
  ...STANDARD, predict: false, penOnly: false, penSeen: false,
  tool: 'pen', penColor: '#14203f', penSize: 5, markerColor: '#ffe45c', markerSize: 24, custom: '#7a3fc4',
  textColor: '#14203f', textSize: 24, shape: 'line', paper: 'lined',
  kind: 'ball', grid: false, gridSize: 36,
  penCase: [ // the first ones, until the user changes them
    { tool: 'pen', kind: 'ball', color: '#14203f', size: 5 }, { tool: 'pen', kind: 'ball', color: '#d8344a', size: 3 },
    { tool: 'pen', kind: 'pencil', color: '#14203f', size: 5 }, { tool: 'marker', color: '#ffe45c', size: 24 }
  ],
  sort: 'updated', folder: 'all', last: null, places: {}, lastBackup: 0
};
try { Object.assign(settings, JSON.parse(localStorage.getItem(KEY))); } catch {}
export function saveSettings() { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch {} }
export const penFeel = () => ({ feel: settings.feel, thinning: settings.thinning, full: settings.full, soft: settings.soft });
