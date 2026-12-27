/**
 * 面板图标（与 OpenChamber 面板 icons.ts 同名同几何）
 * 统一 16×16 网格、1.5px 描边、圆头圆角与 currentColor，随 VS Code 主题自动变色。
 */

/** 图标名 */
export type IconName =
  | 'hideBranches'
  | 'showBranches'
  | 'newBranch'
  | 'updateSelected'
  | 'deleteBranch'
  | 'compareBranch'
  | 'user'
  | 'search'
  | 'fetch'
  | 'favorite'
  | 'favoriteOutline'
  | 'locate'
  | 'settings'
  | 'expandAll'
  | 'collapseAll'
  | 'refresh'
  | 'cherryPick'
  | 'sort'
  | 'regex'
  | 'goToRef'
  | 'graph'
  | 'remote'
  | 'pull'
  | 'push'
  | 'download'
  | 'gearSettings';

/** 图标 SVG 映射 */
export const PANEL_ICONS: Record<IconName, string> = {
  hideBranches: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>`,
  showBranches: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M6 3.5 10.5 8 6 12.5"/></svg>`,
  newBranch: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><circle cx="4.5" cy="4" r="1.5"/><circle cx="4.5" cy="12" r="1.5"/><path d="M4.5 5.5v5"/><path d="M4.5 9.75c0-1.75 1.35-2.75 3.2-2.75h1.3"/><path d="M12 3v5M9.5 5.5h5"/></svg>`,
  updateSelected: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M9.25 3h2.25c.69 0 1.25.56 1.25 1.25v7.5c0 .69-.56 1.25-1.25 1.25H9.25"/><path d="M3 8h7.5M7.75 5.25 10.5 8l-2.75 2.75"/></svg>`,
  deleteBranch: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M2.75 4.25h10.5"/><path d="M6 4.25V2.9c0-.36.29-.65.65-.65h2.7c.36 0 .65.29.65.65v1.35"/><path d="M4.5 4.25l.6 8.15c.04.5.45.88.95.88h3.9c.5 0 .91-.38.95-.88l.6-8.15"/><path d="M6.5 6.75v3.75M9.5 6.75v3.75"/></svg>`,
  compareBranch: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M3.25 5.25h9.5M10 2.5l2.75 2.75L10 8"/><path d="M12.75 10.75h-9.5M6 8l-2.75 2.75L6 13.5"/></svg>`,
  user: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><circle cx="8" cy="5.25" r="2.5"/><path d="M2.75 13.25c.6-2.4 2.5-3.75 5.25-3.75s4.65 1.35 5.25 3.75"/></svg>`,
  search: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><circle cx="7" cy="7" r="4.5"/><path d="M10.35 10.35 13.75 13.75"/></svg>`,
  fetch: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M4.75 12h6.65a2.7 2.7 0 0 0 .4-5.38 4.15 4.15 0 0 0-7.8-1.2A3.25 3.25 0 0 0 4.75 12Z"/><path d="M8 7.1v3.3M6.5 8.9 8 10.4l1.5-1.5"/></svg>`,
  favorite: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path fill="currentColor" stroke="none" d="M8 1.9l1.87 3.79 4.18.61-3.03 2.95.72 4.16L8 11.45l-3.74 1.96.72-4.16L1.95 6.3l4.18-.61L8 1.9Z"/></svg>`,
  favoriteOutline: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M8 2.1l1.8 3.64 4.02.59-2.91 2.83.69 4L8 11.28l-3.6 1.88.69-4-2.91-2.83 4.02-.59L8 2.1Z"/></svg>`,
  locate: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="4.5"/><path d="M8 1.75v2.5M8 11.75v2.5M1.75 8h2.5M11.75 8h2.5"/><circle cx="8" cy="8" r="1.15" fill="currentColor" stroke="none"/></svg>`,
  settings: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M14.24 7.11 14.24 8.89 12.42 9.28 12.03 10.22 13.04 11.78 11.78 13.04 10.22 12.03 9.28 12.42 8.89 14.24 7.11 14.24 6.72 12.42 5.78 12.03 4.22 13.04 2.96 11.78 3.97 10.22 3.58 9.28 1.76 8.89 1.76 7.11 3.58 6.72 3.97 5.78 2.96 4.22 4.22 2.96 5.78 3.97 6.72 3.58 7.11 1.76 8.89 1.76 9.28 3.58 10.22 3.97 11.78 2.96 13.04 4.22 12.03 5.78 12.42 6.72Z"/><circle cx="8" cy="8" r="2.15"/></svg>`,
  expandAll: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M4.5 5.25 8 1.75l3.5 3.5M4.5 10.75 8 14.25l3.5-3.5"/></svg>`,
  collapseAll: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M4.5 2.25 8 5.75l3.5-3.5M4.5 13.75 8 10.25l3.5 3.5"/></svg>`,
  refresh: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M13.25 8a5.25 5.25 0 1 1-1.54-3.72"/><path d="M13.25 2.75v3h-3"/></svg>`,
  cherryPick: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><circle cx="4.5" cy="11.25" r="1.75"/><circle cx="11.5" cy="11.25" r="1.75"/><path d="M4.5 9.5V7.25c0-1.8 1.45-3.25 3.25-3.25h2.25"/><path d="M8.75 2.5 10.5 4 8.75 5.5"/></svg>`,
  sort: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M4 2.75v10.5M1.75 11 4 13.25 6.25 11"/><path d="M12 13.25V2.75M9.75 5 12 2.75 14.25 5"/></svg>`,
  regex: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><circle cx="3.5" cy="11" r="1" fill="currentColor" stroke="none"/><path d="M8.5 4.25v5.5M6.1 5.6l4.8 2.8M10.9 5.6l-4.8 2.8"/><circle cx="12.5" cy="11" r="1" fill="currentColor" stroke="none"/></svg>`,
  goToRef: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M3 8h10M9.5 4.5 13 8l-3.5 3.5"/></svg>`,
  graph: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><circle cx="4" cy="4" r="1.75"/><circle cx="4" cy="12" r="1.75"/><circle cx="12" cy="8" r="1.75"/><path d="M4 5.75v4.5M5.6 4.9h1.8c1.2 0 1.9.8 2.6 1.9l.4.7M5.6 11.1h1.8c1.2 0 1.9-.8 2.6-1.9l.4-.7"/></svg>`,
  remote: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11"/><path d="M8 2.5c1.6 1.6 2.4 3.4 2.4 5.5S9.6 12.9 8 13.5c-1.6-1.6-2.4-3.4-2.4-5.5S6.4 4.1 8 2.5Z"/></svg>`,
  pull: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M8 2.75v8.5M4.75 8.25 8 11.5l3.25-3.25M2.5 13.5h11"/></svg>`,
  push: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M8 11.25v-8.5M4.75 5.5 8 2.25l3.25 3.25M2.5 13.5h11"/></svg>`,
  download: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M8 2.75v8.5M4.75 8.25 8 11.5l3.25-3.25M2.5 13.5h11"/></svg>`,
  gearSettings: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M14.24 7.11 14.24 8.89 12.42 9.28 12.03 10.22 13.04 11.78 11.78 13.04 10.22 12.03 9.28 12.42 8.89 14.24 7.11 14.24 6.72 12.42 5.78 12.03 4.22 13.04 2.96 11.78 3.97 10.22 3.58 9.28 1.76 8.89 1.76 7.11 3.58 6.72 3.97 5.78 2.96 4.22 4.22 2.96 5.78 3.97 6.72 3.58 7.11 1.76 8.89 1.76 9.28 3.58 10.22 3.97 11.78 2.96 13.04 4.22 12.03 5.78 12.42 6.72Z"/><circle cx="8" cy="8" r="2.15"/></svg>`,
};
