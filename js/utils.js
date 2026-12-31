/**
 * Shared formatting, sorting, escaping, and UI helpers.
 */

export function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatFileSize(bytes) {
  const n = Number(bytes || 0);
  if (!n) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

export function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins + ':' + (secs < 10 ? '0' : '') + secs;
}

export function formatDate(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  } catch (_) {
    return '';
  }
}

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base'
});

export function compareNatural(a, b) {
  return naturalCollator.compare(String(a || ''), String(b || ''));
}

export function sortMediaFiles(files, sortBy) {
  const list = files.slice();
  switch (sortBy) {
    case 'name-desc':
      list.sort((a, b) => compareNatural(b.name, a.name));
      break;
    case 'date-desc':
      list.sort((a, b) => getTimeVal(b) - getTimeVal(a) || compareNatural(a.name, b.name));
      break;
    case 'date-asc':
      list.sort((a, b) => getTimeVal(a) - getTimeVal(b) || compareNatural(a.name, b.name));
      break;
    case 'name-asc':
    default:
      list.sort((a, b) => compareNatural(a.name, b.name));
      break;
  }
  return list;
}

function getTimeVal(file) {
  const t = file.takenTime || file.modifiedTime || '';
  if (!t) return 0;
  // Handle EXIF "YYYY:MM:DD HH:MM:SS" format gracefully
  const normalized = /^\d{4}:\d{2}:\d{2}/.test(t)
    ? t.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3')
    : t;
  const ms = Date.parse(normalized);
  return isNaN(ms) ? 0 : ms;
}

export function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function buildEventShareUrl(slug) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  if (slug) {
    url.searchParams.set('event', slug);
  }
  return url.toString();
}

export async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {}
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (_) {}
  document.body.removeChild(ta);
  return ok;
}

export function generateReadablePassword() {
  const words = ['lotus', 'bloom', 'golden', 'festive', 'joyful', 'memory', 'sparkle', 'velvet'];
  const w = words[Math.floor(Math.random() * words.length)];
  const num = Math.floor(1000 + Math.random() * 9000);
  return w + num;
}

export function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function showToast(message, type = 'info', durationMs = 3200) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast--${type}`;
  toast.setAttribute('role', 'status');
  toast.textContent = message;
  container.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add('is-visible'));

  setTimeout(() => {
    toast.classList.remove('is-visible');
    setTimeout(() => toast.remove(), 260);
  }, durationMs);
}

export function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read file ' + file.name));
    reader.readAsDataURL(file);
  });
}
