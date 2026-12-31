/**
 * Unified API client for Google Apps Script Web App + Interactive Demo Mode,
 * plus in-memory thumbnail & preview caches and a batched thumbnail loader.
 */
import { APP_CONFIG } from './config.js';
import { handleDemoRequest } from './demo.js';

const STORAGE_API_URL_KEY = 'epp_custom_api_url';
const STORAGE_DEMO_MODE_KEY = 'epp_demo_mode';

const thumbCache = new Map();
const previewCache = new Map();
const inFlightPreviews = new Map();

// Persistent IndexedDB thumbnail cache so revisit/refresh/tab-switches are instant (0 ms)
const IDB_NAME = 'epp_thumb_cache_v1';
const IDB_STORE = 'thumbs';
let idbPromise = null;

function openThumbDb() {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
  return idbPromise;
}

async function idbGetThumb(fileId) {
  if (isDemoMode()) return null;
  const db = await openThumbDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(fileId);
      req.onsuccess = () => resolve(req.result ? req.result.dataUrl : null);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
}

async function idbPutThumbs(entries) {
  if (isDemoMode() || !entries.length) return;
  const db = await openThumbDb();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    const now = Date.now();
    entries.forEach(([id, dataUrl]) => {
      store.put({ id, dataUrl, ts: now });
    });
  } catch (_) {}
}

async function idbClearThumbs() {
  const db = await openThumbDb();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).clear();
  } catch (_) {}
}

export function getApiUrl() {
  const override = localStorage.getItem(STORAGE_API_URL_KEY);
  return (override != null ? override : APP_CONFIG.apiUrl || '').trim();
}

export function setCustomApiUrl(url) {
  const trimmed = String(url || '').trim();
  if (trimmed) {
    localStorage.setItem(STORAGE_API_URL_KEY, trimmed);
    localStorage.removeItem(STORAGE_DEMO_MODE_KEY);
  } else {
    localStorage.removeItem(STORAGE_API_URL_KEY);
  }
  clearMediaCaches();
}

export function isDemoMode() {
  return localStorage.getItem(STORAGE_DEMO_MODE_KEY) === '1';
}

export function setDemoMode(enabled) {
  if (enabled) {
    localStorage.setItem(STORAGE_DEMO_MODE_KEY, '1');
  } else {
    localStorage.removeItem(STORAGE_DEMO_MODE_KEY);
  }
  clearMediaCaches();
}

export function isConfigured() {
  return Boolean(getApiUrl()) || isDemoMode();
}

export function clearMediaCaches() {
  thumbCache.clear();
  previewCache.clear();
  inFlightPreviews.clear();
  idbClearThumbs();
}

export function getCachedThumb(fileId) {
  return thumbCache.get(fileId) || null;
}

export function getCachedPreview(fileId) {
  return previewCache.get(fileId) || null;
}

export async function apiCall(action, payload = {}, token = null) {
  const body = Object.assign({ action }, payload);
  if (token) body.token = token;

  if (isDemoMode()) {
    return handleDemoRequest(action, body);
  }

  const url = getApiUrl();
  if (!url) {
    throw new Error('Backend URL is not configured yet. Set your Apps Script URL or try Demo Mode.');
  }

  // Use text/plain to keep this a CORS simple request (no preflight OPTIONS on Apps Script)
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body),
    redirect: 'follow'
  });

  if (!resp.ok) {
    throw new Error(`Network error (${resp.status}). Check your Apps Script deployment.`);
  }

  let data;
  try {
    data = await resp.json();
  } catch (_) {
    throw new Error('Invalid response from Apps Script. Make sure deployment access is set to "Anyone".');
  }

  if (!data || data.ok === false) {
    const err = new Error((data && data.error) || 'Request failed');
    err.code = data && data.code ? data.code : 'API_ERROR';
    throw err;
  }

  return data;
}

/**
 * Smart batched thumbnail queue:
 * 1. Instant sync hit from in-memory Map
 * 2. Instant (~2ms) hit from persistent IndexedDB cache across reloads/tab switches
 * 3. Parallel batches (3 concurrent x 8 thumbs) from Apps Script CacheService fast-path
 */
export class ThumbnailLoader {
  constructor(getToken) {
    this.getToken = getToken;
    this.pending = new Map(); // fileId -> Set<callback>
    this.activeRequests = 0;
    this.maxConcurrent = 3;
    this.flushTimer = null;
    this.destroyed = false;
  }

  request(fileId, onLoaded) {
    if (this.destroyed) return;
    const cached = thumbCache.get(fileId);
    if (cached) {
      onLoaded(cached);
      return;
    }

    idbGetThumb(fileId).then((diskThumb) => {
      if (this.destroyed) return;
      if (diskThumb) {
        thumbCache.set(fileId, diskThumb);
        onLoaded(diskThumb);
        return;
      }
      if (!this.pending.has(fileId)) {
        this.pending.set(fileId, new Set());
      }
      this.pending.get(fileId).add(onLoaded);
      this.scheduleFlush();
    });
  }

  cancel(fileId, onLoaded) {
    const cbs = this.pending.get(fileId);
    if (!cbs) return;
    cbs.delete(onLoaded);
    if (cbs.size === 0) this.pending.delete(fileId);
  }

  scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.pump();
    }, 15);
  }

  pump() {
    if (this.destroyed) return;
    while (this.activeRequests < this.maxConcurrent && this.pending.size > 0) {
      const batchSize = APP_CONFIG.thumbBatchSize || 8;
      const batchIds = [];
      const batchCallbacks = new Map();

      for (const [id, cbs] of this.pending.entries()) {
        batchIds.push(id);
        batchCallbacks.set(id, cbs);
        this.pending.delete(id);
        if (batchIds.length >= batchSize) break;
      }

      if (!batchIds.length) break;
      this.fetchBatch(batchIds, batchCallbacks);
    }
  }

  async fetchBatch(ids, callbackMap) {
    this.activeRequests++;
    try {
      const token = this.getToken();
      if (!token) return;
      const size = APP_CONFIG.thumbSize || 320;
      const res = await apiCall('thumbnails', { fileIds: ids, size }, token);
      if (this.destroyed) return;
      const map = res.thumbnails || {};
      const toPersist = [];
      ids.forEach((id) => {
        const dataUrl = map[id] || null;
        if (dataUrl) {
          thumbCache.set(id, dataUrl);
          toPersist.push([id, dataUrl]);
        }
        const cbs = callbackMap.get(id);
        if (cbs) cbs.forEach((fn) => fn(dataUrl));
      });
      if (toPersist.length) {
        idbPutThumbs(toPersist);
      }
    } catch (_) {
      if (!this.destroyed) {
        ids.forEach((id) => {
          const cbs = callbackMap.get(id);
          if (cbs) cbs.forEach((fn) => fn(null));
        });
      }
    } finally {
      this.activeRequests--;
      if (!this.destroyed && this.pending.size > 0) {
        this.pump();
      }
    }
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.flushTimer);
    this.pending.clear();
  }
}

export async function fetchPreviewImage(fileId, token, size = 1600) {
  if (previewCache.has(fileId)) {
    return previewCache.get(fileId);
  }
  if (inFlightPreviews.has(fileId)) {
    return inFlightPreviews.get(fileId);
  }

  const promise = apiCall('preview', { fileId, size }, token)
    .then((res) => {
      if (res.dataUrl) {
        // Keep preview cache bounded to ~35 HD images so mobile RAM stays comfortable
        if (previewCache.size >= 35) {
          const oldest = previewCache.keys().next().value;
          previewCache.delete(oldest);
        }
        previewCache.set(fileId, res.dataUrl);
      }
      return res.dataUrl || null;
    })
    .finally(() => {
      inFlightPreviews.delete(fileId);
    });

  inFlightPreviews.set(fileId, promise);
  return promise;
}
