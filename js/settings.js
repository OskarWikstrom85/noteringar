import { STANDARD } from './ink.js';
const KEY = 'noteringar-settings';
export const settings = {
  ...STANDARD, predict: false, penOnly: false, penSeen: false,
  tool: 'pen', penColor: '#14203f', penSize: 5, markerColor: '#ffe45c', markerSize: 24, custom: '#7a3fc4',
  textColor: '#14203f', textSize: 24, shape: 'line', paper: 'lined',
  sort: 'updated', folder: 'all', last: null, places: {}, lastBackup: 0
};
try { Object.assign(settings, JSON.parse(localStorage.getItem(KEY))); } catch {}
export function saveSettings() { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch {} }
export const penFeel = () => ({ feel: settings.feel, thinning: settings.thinning, full: settings.full, soft: settings.soft });
