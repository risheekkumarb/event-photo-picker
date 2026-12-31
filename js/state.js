/**
 * Lightweight session & UI state management.
 */

const SESSION_KEY = 'epp_session_v1';
const THEME_KEY = 'epp_theme_v1';
const DENSITY_KEY = 'epp_density_v1';

export const state = {
  // Auth session: { role: 'selector' | 'admin', token, event?, returnAdminToken? }
  session: loadSession(),
  theme: loadTheme(),
  density: localStorage.getItem(DENSITY_KEY) || 'comfortable', // 'comfortable' | 'compact'

  // Active Selector Workspace state
  view: 'source', // 'source' | 'dest'
  folderId: null,
  breadcrumbs: [],
  folders: [],
  files: [],
  counts: {
    sourceRootCount: null,
    destTotal: 0
  },
  filter: 'all', // 'all' | 'unselected' | 'selected'
  sortBy: 'name-asc',
  searchQuery: '',
  checkedIds: new Set(),
  visibleLimit: 60,
  loadingFolder: false,
  folderError: null
};

function loadSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

export function saveSession(session) {
  state.session = session;
  if (session) {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } else {
    sessionStorage.removeItem(SESSION_KEY);
  }
}

export function clearSession() {
  saveSession(null);
  state.checkedIds.clear();
  state.files = [];
  state.folders = [];
  state.breadcrumbs = [];
  state.folderId = null;
}

function loadTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'dark' || saved === 'light') return saved;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

export function applyTheme(theme) {
  state.theme = theme;
  localStorage.setItem(THEME_KEY, theme);
  document.documentElement.setAttribute('data-theme', theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', theme === 'dark' ? '#121110' : '#faf8f5');
  }
}

export function toggleTheme() {
  applyTheme(state.theme === 'dark' ? 'light' : 'dark');
}

export function setDensity(density) {
  state.density = density;
  localStorage.setItem(DENSITY_KEY, density);
}
