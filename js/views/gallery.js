/**
 * Selector Workspace View (Mobile-First Dual-Folder Photo Picker)
 * - Instant optimistic Select / Deselect (0ms UI lag in both Grid and Lightbox)
 * - Smart background batch sync: flushes automatically at N queued items (default 5)
 *   OR after idle timeout (default 4s), or immediately on "Sync Now" / tab switch
 * - Full subfolder breadcrumb navigation inside both Source & Selected folders
 * - Lazy-loaded batched thumbnails via IntersectionObserver + IndexedDB cache
 */
import { APP_CONFIG } from '../config.js';
import { apiCall, getCachedThumb, isDemoMode, ThumbnailLoader } from '../api.js';
import { clearSession, saveSession, setDensity, state, toggleTheme } from '../state.js';
import {
  compareNatural,
  debounce,
  escapeHtml,
  formatDuration,
  formatFileSize,
  showToast,
  sortMediaFiles
} from '../utils.js';
import { closeLightbox, openLightbox, refreshLightboxState } from './lightbox.js';
import { moonIcon, sunIcon } from './gate.js';

let activeCleanup = null;

export function destroyGalleryView() {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
}

export function renderGalleryView(root, { onLogout, onReturnAdmin }) {
  destroyGalleryView();

  const thumbLoader = new ThumbnailLoader(() => state.session && state.session.token);
  let tileObserver = null;
  let sentinelObserver = null;
  let destroyed = false;

  // ==========================================================================
  // OPTIMISTIC BATCH SYNC QUEUE (Volume OR Idle-Time triggered)
  // ==========================================================================
  const syncState = {
    pendingCopies: new Set(),      // sourceFileIds waiting to be copied
    pendingRemoves: new Map(),     // destFileId -> { sourceFileId, name }
    inFlightCopies: new Set(),     // sourceFileIds currently copying
    inFlightRemoves: new Set(),    // destFileIds currently removing
    desiredSelected: new Map(),    // sourceOrDestKey -> boolean (resolves mid-flight toggles)
    idleTimer: null,
    flushing: false,
    flushPromise: null,
    lastError: null
  };

  function getPendingCount() {
    return syncState.pendingCopies.size + syncState.pendingRemoves.size;
  }

  function getInFlightCount() {
    return syncState.inFlightCopies.size + syncState.inFlightRemoves.size;
  }

  function getSyncSummary() {
    return {
      pending: getPendingCount(),
      inFlight: getInFlightCount(),
      syncing: syncState.flushing,
      error: syncState.lastError
    };
  }

  function scheduleSync() {
    clearTimeout(syncState.idleTimer);
    syncState.lastError = null;
    const threshold = APP_CONFIG.syncBatchThreshold || 5;
    const idleMs = APP_CONFIG.syncIdleMs || 4000;

    if (getPendingCount() >= threshold) {
      flushSyncQueue();
    } else if (getPendingCount() > 0) {
      syncState.idleTimer = setTimeout(() => {
        syncState.idleTimer = null;
        flushSyncQueue();
      }, idleMs);
    }
    updateSyncUI();
  }

  /**
   * Instant optimistic select/deselect for both All Photos and Selected Folder.
   * Zero blocking network wait! Changes batch-sync automatically by volume or time.
   */
  function toggleFileSelection(file) {
    if (!file) return;

    if (state.view === 'source') {
      const sourceId = file.id;
      const wantSelected = !file.isSelected;
      syncState.desiredSelected.set(sourceId, wantSelected);

      if (wantSelected) {
        // Optimistically mark selected immediately
        file.isSelected = true;
        state.counts.destTotal = (state.counts.destTotal || 0) + 1;

        if (file.destFileId && syncState.pendingRemoves.has(file.destFileId)) {
          // Was queued for removal — just cancel removal! (0 API calls)
          syncState.pendingRemoves.delete(file.destFileId);
          file.syncState = null;
        } else if (!file.destFileId || syncState.inFlightRemoves.has(file.destFileId)) {
          // Queue for copy (or let in-flight remove finish and re-copy)
          if (!syncState.inFlightCopies.has(sourceId) && !syncState.inFlightRemoves.has(file.destFileId)) {
            syncState.pendingCopies.add(sourceId);
          }
          file.syncState = 'pending-copy';
        }
      } else {
        // Optimistically deselect immediately
        file.isSelected = false;
        state.counts.destTotal = Math.max(0, (state.counts.destTotal || 0) - 1);

        if (syncState.pendingCopies.has(sourceId)) {
          // Wasn't copied to Drive yet — just drop from queue! (0 API calls)
          syncState.pendingCopies.delete(sourceId);
          file.syncState = null;
        } else if (file.destFileId) {
          // Already copied to Drive — queue background removal of the copy in Selected folder
          if (!syncState.inFlightRemoves.has(file.destFileId)) {
            syncState.pendingRemoves.set(file.destFileId, { sourceFileId: sourceId, name: file.name });
          }
          file.syncState = 'pending-remove';
        } else {
          // Currently copying in-flight: flush handler will see desiredSelected=false and remove once copy returns
          file.syncState = 'pending-remove';
        }
      }

      syncCardDom(file);
      updateTabCountsDom();
      scheduleSync();
      refreshLightboxState();
      return;
    }

    // Selected Folder view (file.id IS the destFileId)
    const destId = file.id;
    const wantSelected = !file.isSelected;
    syncState.desiredSelected.set(destId, wantSelected);

    if (!wantSelected) {
      file.isSelected = false;
      file.syncState = 'pending-remove';
      state.counts.destTotal = Math.max(0, (state.counts.destTotal || 0) - 1);
      if (!syncState.inFlightRemoves.has(destId)) {
        syncState.pendingRemoves.set(destId, { sourceFileId: file.sourceFileId || null, name: file.name });
      }
    } else {
      // Undo deselect before it flushed (or re-copy if already removed & we know sourceFileId)
      if (syncState.pendingRemoves.has(destId)) {
        syncState.pendingRemoves.delete(destId);
        file.isSelected = true;
        file.syncState = null;
        state.counts.destTotal = (state.counts.destTotal || 0) + 1;
      } else if (file.sourceFileId) {
        file.isSelected = true;
        file.syncState = 'pending-copy';
        state.counts.destTotal = (state.counts.destTotal || 0) + 1;
        syncState.pendingCopies.add(file.sourceFileId);
      } else {
        showToast('Already removed from Selected folder.', 'info');
        return;
      }
    }

    syncCardDom(file);
    updateTabCountsDom();
    scheduleSync();
    refreshLightboxState();
  }

  async function flushSyncQueue() {
    clearTimeout(syncState.idleTimer);
    syncState.idleTimer = null;

    if (syncState.flushing) {
      return syncState.flushPromise;
    }
    if (getPendingCount() === 0) {
      return;
    }

    syncState.flushing = true;
    syncState.lastError = null;
    updateSyncUI();

    const batchSize = APP_CONFIG.transferBatchSize || 5;

    syncState.flushPromise = (async () => {
      let totalCopied = 0;
      let totalRemoved = 0;

      try {
        while (!destroyed && (syncState.pendingCopies.size > 0 || syncState.pendingRemoves.size > 0)) {
          // 1. Flush a batch of copies
          if (syncState.pendingCopies.size > 0) {
            const copyIds = Array.from(syncState.pendingCopies).slice(0, batchSize);
            copyIds.forEach((id) => {
              syncState.pendingCopies.delete(id);
              syncState.inFlightCopies.add(id);
            });
            updateSyncUI();

            try {
              const res = await apiCall('copyFiles', { fileIds: copyIds }, state.session.token);
              if (destroyed) return;

              const doneMap = new Map();
              (res.copied || []).forEach((item) => {
                totalCopied++;
                doneMap.set(item.sourceId, item.destId);
              });
              (res.skipped || []).forEach((item) => {
                doneMap.set(item.sourceId, item.destId);
              });

              copyIds.forEach((srcId) => {
                syncState.inFlightCopies.delete(srcId);
                const destId = doneMap.get(srcId);
                const f = state.files.find((x) => x.id === srcId || x.sourceFileId === srcId);

                if (destId) {
                  if (f) f.destFileId = destId;
                  // If user deselected this photo while copy was in flight, queue removal now!
                  if (syncState.desiredSelected.get(srcId) === false) {
                    syncState.pendingRemoves.set(destId, { sourceFileId: srcId, name: f ? f.name : '' });
                    if (f) {
                      f.isSelected = false;
                      f.syncState = 'pending-remove';
                    }
                  } else if (f) {
                    f.isSelected = true;
                    f.syncState = null;
                  }
                  if (f) syncCardDom(f);
                } else {
                  // Copy failed for this item — re-queue for retry
                  if (syncState.desiredSelected.get(srcId) !== false) {
                    syncState.pendingCopies.add(srcId);
                    syncState.lastError = 'Some photos could not be copied. Tap Retry.';
                  }
                }
              });

              if (res.destTotal != null && getPendingCount() === 0) {
                state.counts.destTotal = res.destTotal;
                updateTabCountsDom();
              }
            } catch (err) {
              // Network error — put batch back in queue for retry
              copyIds.forEach((srcId) => {
                syncState.inFlightCopies.delete(srcId);
                if (syncState.desiredSelected.get(srcId) !== false) {
                  syncState.pendingCopies.add(srcId);
                }
              });
              syncState.lastError = err.message || 'Sync paused due to network error.';
              break;
            }
          }

          // 2. Flush a batch of removals (copies inside Selected folder only)
          if (syncState.pendingRemoves.size > 0) {
            const removeEntries = Array.from(syncState.pendingRemoves.entries()).slice(0, batchSize);
            const removeIds = removeEntries.map(([destId]) => destId);
            removeIds.forEach((id) => {
              syncState.pendingRemoves.delete(id);
              syncState.inFlightRemoves.add(id);
            });
            updateSyncUI();

            try {
              const res = await apiCall('removeFiles', { fileIds: removeIds }, state.session.token);
              if (destroyed) return;

              const removedSet = new Set((res.removed || []).map((r) => r.id));
              totalRemoved += removedSet.size;

              removeEntries.forEach(([destId, info]) => {
                syncState.inFlightRemoves.delete(destId);
                const f = state.files.find((x) => x.destFileId === destId || x.id === destId);
                const key = info.sourceFileId || destId;

                if (removedSet.has(destId)) {
                  if (f && state.view === 'source') {
                    f.destFileId = null;
                  }
                  // If user re-selected this photo while remove was in flight, re-queue copy now!
                  if (syncState.desiredSelected.get(key) === true && info.sourceFileId) {
                    syncState.pendingCopies.add(info.sourceFileId);
                    if (f) {
                      f.isSelected = true;
                      f.syncState = 'pending-copy';
                    }
                  } else if (f) {
                    f.isSelected = false;
                    f.syncState = null;
                  }
                  if (f) syncCardDom(f);
                } else {
                  if (syncState.desiredSelected.get(key) === false) {
                    syncState.pendingRemoves.set(destId, info);
                    syncState.lastError = 'Some deselections could not sync. Tap Retry.';
                  }
                }
              });

              if (res.destTotal != null && getPendingCount() === 0) {
                state.counts.destTotal = res.destTotal;
                updateTabCountsDom();
              }
            } catch (err) {
              removeEntries.forEach(([destId, info]) => {
                syncState.inFlightRemoves.delete(destId);
                const key = info.sourceFileId || destId;
                if (syncState.desiredSelected.get(key) === false) {
                  syncState.pendingRemoves.set(destId, info);
                }
              });
              syncState.lastError = err.message || 'Sync paused due to network error.';
              break;
            }
          }

          if (syncState.lastError) break;
        }
      } finally {
        syncState.flushing = false;
        syncState.flushPromise = null;
        if (!destroyed) {
          updateSyncUI();
          refreshLightboxState();
          if (!syncState.lastError && (totalCopied > 0 || totalRemoved > 0)) {
            const parts = [];
            if (totalCopied > 0) parts.push(`copied ${totalCopied}`);
            if (totalRemoved > 0) parts.push(`deselected ${totalRemoved}`);
            showToast(`Synced to Drive (${parts.join(', ')})`, 'success', 2200);
          }
        }
      }
    })();

    return syncState.flushPromise;
  }

  // Warn before closing tab if selections haven't synced yet
  const onBeforeUnload = (e) => {
    if (getPendingCount() > 0 || syncState.flushing) {
      e.preventDefault();
      e.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  // ==========================================================================
  // FOLDER LOADING & FILTERING
  // ==========================================================================
  const getFilteredFiles = () => {
    let list = state.files;
    if (state.view === 'source') {
      if (state.filter === 'selected') {
        list = list.filter((f) => f.isSelected);
      } else if (state.filter === 'unselected') {
        list = list.filter((f) => !f.isSelected);
      }
    }
    const q = state.searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter((f) => String(f.name || '').toLowerCase().includes(q));
    }
    return sortMediaFiles(list, state.sortBy);
  };

  async function loadFolder(view = state.view, folderId = null) {
    // Always sync pending changes before opening Selected Folder or refreshing so counts match Drive
    if (getPendingCount() > 0 || syncState.flushing) {
      state.loadingFolder = true;
      render();
      await flushSyncQueue();
      if (destroyed) return;
    }

    state.view = view;
    state.folderId = folderId;
    state.checkedIds.clear();
    state.visibleLimit = APP_CONFIG.renderChunkSize || 60;
    state.loadingFolder = true;
    state.folderError = null;
    render();

    try {
      const res = await apiCall(
        'listFolder',
        { view, folderId },
        state.session.token
      );
      if (destroyed) return;
      state.folderId = res.folderId;
      state.breadcrumbs = res.breadcrumbs || [];
      state.folders = (res.folders || []).slice().sort((a, b) => compareNatural(a.name, b.name));
      state.files = (res.files || []).map((f) => ({ ...f, syncState: null }));
      if (res.counts) {
        if (res.counts.sourceRootCount != null) {
          state.counts.sourceRootCount = res.counts.sourceRootCount;
        }
        if (res.counts.destTotal != null) {
          state.counts.destTotal = res.counts.destTotal;
        }
      }
      state.loadingFolder = false;
      render();
    } catch (err) {
      if (destroyed) return;
      state.loadingFolder = false;
      if (err.code === 'AUTH_ERROR') {
        showToast(err.message || 'Session expired.', 'error');
        clearSession();
        onLogout();
        return;
      }
      state.folderError = err.message || 'Could not load folder.';
      render();
    }
  }

  // Bulk remove in Selected Folder tab (with confirmation)
  async function removeBulkFromDest(ids) {
    if (!ids.length) return;
    const confirmed = await showConfirmModal({
      title: `Remove ${ids.length} photo${ids.length === 1 ? '' : 's'} from Selected?`,
      message: 'This moves the copied photo(s) in the Selected folder to Google Drive Trash. Your original photos in the Source folder stay completely safe.',
      confirmLabel: 'Remove from Selected',
      danger: true
    });
    if (!confirmed) return;

    ids.forEach((id) => {
      const f = state.files.find((x) => x.id === id);
      if (f && f.isSelected) {
        toggleFileSelection(f);
      }
      state.checkedIds.delete(id);
    });
    await flushSyncQueue();
    if (!destroyed) {
      state.files = state.files.filter((f) => f.isSelected);
      render();
    }
  }

  // ==========================================================================
  // TARGETED DOM UPDATES (Instant 0ms feedback without re-rendering whole grid)
  // ==========================================================================
  function updateTabCountsDom() {
    const destBadge = root.querySelector('.folder-tab[data-view="dest"] .tab-count');
    if (destBadge) {
      destBadge.textContent = String(state.counts.destTotal || 0);
    }
    const summaryEl = root.querySelector('#result-summary');
    if (summaryEl && state.view === 'source') {
      const filtered = getFilteredFiles();
      const visibleCount = Math.min(filtered.length, state.visibleLimit);
      const selectedInView = state.files.filter((f) => f.isSelected).length;
      summaryEl.textContent = `Showing ${visibleCount} of ${filtered.length} photos · ${selectedInView} selected in this folder`;
    }
  }

  function syncCardDom(file) {
    const card = root.querySelector(`.photo-card[data-id="${CSS.escape(file.id)}"]`);
    if (!card) return;

    if (state.view === 'source') {
      const isSelected = Boolean(file.isSelected);
      const isQueued = file.syncState === 'pending-copy';
      card.classList.toggle('is-already-selected', isSelected && !isQueued);
      card.classList.toggle('is-checked', isSelected);

      const cb = card.querySelector('.photo-card__check');
      if (cb) {
        cb.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
        cb.setAttribute('aria-label', `${isSelected ? 'Deselect' : 'Select'} ${file.name}`);
      }

      const media = card.querySelector('.photo-card__media');
      if (media) {
        let badge = media.querySelector('.media-badge--selected, .media-badge--queued');
        if (isSelected) {
          if (!badge) {
            badge = document.createElement('span');
            media.appendChild(badge);
          }
          if (isQueued) {
            badge.className = 'media-badge media-badge--queued';
            badge.textContent = 'Queued';
          } else {
            badge.className = 'media-badge media-badge--selected';
            badge.textContent = '\u2713 Selected';
          }
        } else if (badge) {
          badge.remove();
        }
      }
    } else {
      card.classList.toggle('is-deselected-dest', !file.isSelected);
    }
  }

  function updateSyncUI() {
    const bar = root.querySelector('#transfer-bar');
    if (!bar) return;

    // Selected Folder bulk checkbox bar takes priority if user checked items there
    if (state.view === 'dest' && state.checkedIds.size > 0 && !syncState.flushing) {
      bar.classList.add('is-visible');
      bar.innerHTML = `
        <div class="transfer-bar__inner">
          <div class="transfer-bar__info">
            <strong>${state.checkedIds.size}</strong> <span>selected to remove</span>
            <button type="button" class="link-btn" id="btn-clear-checked">Clear</button>
          </div>
          <button type="button" class="btn btn--danger btn--sm" id="btn-remove-bulk">
            Remove Selected
          </button>
        </div>
      `;
      bar.querySelector('#btn-clear-checked')?.addEventListener('click', () => {
        state.checkedIds.clear();
        syncDestChecksDom();
        updateSyncUI();
      });
      bar.querySelector('#btn-remove-bulk')?.addEventListener('click', () => {
        removeBulkFromDest(Array.from(state.checkedIds));
      });
      return;
    }

    const pending = getPendingCount();
    const inFlight = getInFlightCount();

    if (syncState.flushing) {
      const total = pending + inFlight;
      bar.classList.add('is-visible');
      bar.innerHTML = `
        <div class="sync-bar">
          <div class="sync-bar__left">
            <span class="sync-spinner"></span>
            <span>Syncing ${total} change${total === 1 ? '' : 's'} to Google Drive…</span>
          </div>
        </div>
      `;
      return;
    }

    if (syncState.lastError && pending > 0) {
      bar.classList.add('is-visible');
      bar.innerHTML = `
        <div class="sync-bar">
          <div class="sync-bar__left sync-bar__left--err">
            <span>${escapeHtml(syncState.lastError)} (${pending} pending)</span>
          </div>
          <button type="button" class="btn btn--primary btn--sm" id="btn-sync-now">Retry Sync</button>
        </div>
      `;
      bar.querySelector('#btn-sync-now')?.addEventListener('click', () => flushSyncQueue());
      return;
    }

    if (pending > 0) {
      const threshold = APP_CONFIG.syncBatchThreshold || 5;
      bar.classList.add('is-visible');
      bar.innerHTML = `
        <div class="sync-bar">
          <div class="sync-bar__left">
            <span class="lb-sync-dot lb-sync-dot--queued"></span>
            <span><strong>${pending}</strong> queued &middot; auto-syncs at ${threshold} or in a few sec</span>
          </div>
          <button type="button" class="btn btn--primary btn--sm" id="btn-sync-now">Sync Now</button>
        </div>
      `;
      bar.querySelector('#btn-sync-now')?.addEventListener('click', () => flushSyncQueue());
      return;
    }

    bar.classList.remove('is-visible');
    bar.innerHTML = '';
  }

  function syncDestChecksDom() {
    root.querySelectorAll('.photo-card').forEach((card) => {
      const id = card.dataset.id;
      const checked = state.checkedIds.has(id);
      card.classList.toggle('is-checked', checked);
      const cb = card.querySelector('.photo-card__check');
      if (cb) cb.setAttribute('aria-pressed', checked ? 'true' : 'false');
    });
  }

  // ==========================================================================
  // OBSERVERS & RENDERING
  // ==========================================================================
  function setupObservers() {
    if (tileObserver) tileObserver.disconnect();
    if (sentinelObserver) sentinelObserver.disconnect();

    tileObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const card = entry.target;
          const fileId = card.dataset.id;
          if (!fileId || card.dataset.thumbState === 'loaded' || card.dataset.thumbState === 'loading') {
            return;
          }
          card.dataset.thumbState = 'loading';
          thumbLoader.request(fileId, (dataUrl) => {
            if (destroyed) return;
            const img = card.querySelector('.photo-card__img');
            const skel = card.querySelector('.photo-card__skeleton');
            if (dataUrl && img) {
              img.src = dataUrl;
              img.classList.add('is-loaded');
              card.dataset.thumbState = 'loaded';
            } else {
              card.dataset.thumbState = 'failed';
            }
            if (skel) skel.hidden = true;
          });
          tileObserver.unobserve(card);
        });
      },
      { rootMargin: '260px 0px' }
    );

    root.querySelectorAll('.photo-card').forEach((card) => {
      const id = card.dataset.id;
      const cached = getCachedThumb(id);
      if (cached) {
        const img = card.querySelector('.photo-card__img');
        const skel = card.querySelector('.photo-card__skeleton');
        if (img) {
          img.src = cached;
          img.classList.add('is-loaded');
        }
        if (skel) skel.hidden = true;
        card.dataset.thumbState = 'loaded';
      } else {
        tileObserver.observe(card);
      }
    });

    const sentinel = root.querySelector('#scroll-sentinel');
    if (sentinel) {
      sentinelObserver = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            state.visibleLimit += APP_CONFIG.renderChunkSize || 60;
            renderGridOnly();
          }
        },
        { rootMargin: '400px 0px' }
      );
      sentinelObserver.observe(sentinel);
    }
  }

  function renderGridOnly() {
    const gridWrap = root.querySelector('#gallery-body');
    if (!gridWrap) return;

    const filtered = getFilteredFiles();
    const visible = filtered.slice(0, state.visibleLimit);
    const hasMore = filtered.length > visible.length;

    const countInfo = root.querySelector('#result-summary');
    if (countInfo) {
      const selectedInView = state.files.filter((f) => f.isSelected).length;
      if (state.view === 'source') {
        countInfo.textContent = `Showing ${visible.length} of ${filtered.length} photos · ${selectedInView} selected in this folder`;
      } else {
        countInfo.textContent = `Showing ${visible.length} of ${filtered.length} selected photo${filtered.length === 1 ? '' : 's'}`;
      }
    }

    if (!state.folders.length && !filtered.length) {
      gridWrap.innerHTML = `
        <div class="empty-state">
          <div class="empty-state__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="10.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
          </div>
          <h3>${state.view === 'dest' ? 'No selected photos yet' : 'No matching photos'}</h3>
          <p>${state.view === 'dest'
            ? 'Switch to All Photos and tap photos to select them — they sync automatically to this folder.'
            : (state.searchQuery || state.filter !== 'all'
                ? 'Try clearing your search or changing the filter.'
                : 'This folder has no photos or videos yet.')
          }</p>
          ${state.view === 'dest'
            ? `<button type="button" class="btn btn--primary" id="btn-go-source">Browse All Photos</button>`
            : (state.searchQuery || state.filter !== 'all'
                ? `<button type="button" class="btn btn--ghost" id="btn-reset-filters">Reset Filters</button>`
                : '')
          }
        </div>
      `;
      gridWrap.querySelector('#btn-go-source')?.addEventListener('click', () => loadFolder('source', null));
      gridWrap.querySelector('#btn-reset-filters')?.addEventListener('click', () => {
        state.filter = 'all';
        state.searchQuery = '';
        render();
      });
      return;
    }

    const foldersHtml = state.folders.length ? `
      <div class="subfolder-section">
        <div class="section-label">Folders (${state.folders.length})</div>
        <div class="subfolder-grid">
          ${state.folders.map((folder) => `
            <button type="button" class="subfolder-card" data-folder-id="${escapeHtml(folder.id)}">
              <span class="subfolder-card__icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
              </span>
              <span class="subfolder-card__name">${escapeHtml(folder.name)}</span>
              <span class="subfolder-card__chevron">&rsaquo;</span>
            </button>
          `).join('')}
        </div>
      </div>
    ` : '';

    const photosHtml = visible.length ? `
      <div class="photo-grid photo-grid--${state.density}">
        ${visible.map((file, idx) => {
          const isVideo = String(file.mimeType || '').startsWith('video/');
          const isSource = state.view === 'source';
          const isSelected = Boolean(file.isSelected);
          const isQueued = file.syncState === 'pending-copy';
          const isChecked = isSource ? isSelected : state.checkedIds.has(file.id);
          const cardClasses = [
            'photo-card',
            isChecked ? 'is-checked' : '',
            isSource && isSelected && !isQueued ? 'is-already-selected' : '',
            !isSource && !isSelected ? 'is-deselected-dest' : ''
          ].filter(Boolean).join(' ');

          return `
            <article class="${cardClasses}" data-id="${escapeHtml(file.id)}" data-idx="${idx}">
              <div class="photo-card__media" role="button" tabindex="0" aria-label="View ${escapeHtml(file.name)}">
                <div class="photo-card__skeleton"></div>
                <img class="photo-card__img" alt="${escapeHtml(file.name)}" loading="lazy" decoding="async">
                ${isVideo ? `<span class="media-badge media-badge--video">&#9654; ${file.durationMillis ? escapeHtml(formatDuration(file.durationMillis)) : 'Video'}</span>` : ''}
                ${isSource && isSelected
                  ? (isQueued
                      ? `<span class="media-badge media-badge--queued">Queued</span>`
                      : `<span class="media-badge media-badge--selected">&#10003; Selected</span>`)
                  : ''}
              </div>
              <button type="button" class="photo-card__check" aria-pressed="${isChecked ? 'true' : 'false'}"
                aria-label="${isSource ? (isSelected ? 'Deselect' : 'Select') : (isChecked ? 'Unmark' : 'Mark to remove')} ${escapeHtml(file.name)}"
                title="${isSource ? (isSelected ? 'Deselect photo' : 'Select photo') : 'Select to remove'}">
                <span class="check-circle">
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
                </span>
              </button>
              <div class="photo-card__caption">
                <span class="photo-card__name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
                <span class="photo-card__size">${escapeHtml(formatFileSize(file.size))}</span>
              </div>
            </article>
          `;
        }).join('')}
      </div>
      ${hasMore ? `
        <div id="scroll-sentinel" class="load-more-wrap">
          <button type="button" class="btn btn--ghost" id="btn-load-more">
            Load more photos (${filtered.length - visible.length} remaining)
          </button>
        </div>
      ` : ''}
    ` : '';

    gridWrap.innerHTML = foldersHtml + photosHtml;

    // Bind subfolder navigation
    gridWrap.querySelectorAll('.subfolder-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        loadFolder(state.view, btn.dataset.folderId);
      });
    });

    // Bind card interactions
    gridWrap.querySelectorAll('.photo-card').forEach((card) => {
      const id = card.dataset.id;
      const idx = Number(card.dataset.idx);

      card.querySelector('.photo-card__check')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (state.view === 'source') {
          const file = state.files.find((x) => x.id === id);
          if (file) toggleFileSelection(file);
        } else {
          if (state.checkedIds.has(id)) {
            state.checkedIds.delete(id);
          } else {
            state.checkedIds.add(id);
          }
          syncDestChecksDom();
          updateSyncUI();
        }
      });

      const openPreview = () => {
        openLightbox({
          files: filtered.slice(),
          startIndex: idx,
          view: state.view,
          getToken: () => state.session && state.session.token,
          getSyncSummary,
          onToggleSelect: (file) => toggleFileSelection(file),
          onFlushSync: () => flushSyncQueue()
        });
      };

      const mediaEl = card.querySelector('.photo-card__media');
      mediaEl?.addEventListener('click', openPreview);
      mediaEl?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openPreview();
        }
      });
    });

    gridWrap.querySelector('#btn-load-more')?.addEventListener('click', () => {
      state.visibleLimit += APP_CONFIG.renderChunkSize || 60;
      renderGridOnly();
    });

    setupObservers();
  }

  function render() {
    const eventName = state.session?.event?.name || 'Event Gallery';
    const hasAdminReturn = Boolean(state.session?.returnAdminToken);
    const demo = isDemoMode();

    root.innerHTML = `
      <div class="workspace-page">
        <header class="ws-header">
          <div class="ws-header__top">
            <div class="ws-brand">
              ${hasAdminReturn ? `
                <button type="button" class="btn btn--ghost btn--sm" id="btn-back-admin">&larr; Admin</button>
              ` : ''}
              <h1 class="ws-title">${escapeHtml(eventName)}</h1>
              ${demo ? `<span class="badge badge--amber">Demo</span>` : ''}
            </div>
            <div class="ws-header__actions">
              <button type="button" class="icon-btn" id="btn-refresh" title="Refresh folder" aria-label="Refresh">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg>
              </button>
              <button type="button" class="icon-btn" id="btn-theme" title="Toggle theme" aria-label="Toggle theme">
                ${state.theme === 'dark' ? sunIcon() : moonIcon()}
              </button>
              <button type="button" class="btn btn--ghost btn--sm" id="btn-logout">Exit</button>
            </div>
          </div>

          <nav class="folder-tabs" role="tablist" aria-label="Event folders">
            <button type="button" role="tab" aria-selected="${state.view === 'source'}"
              class="folder-tab ${state.view === 'source' ? 'is-active' : ''}" data-view="source">
              <span>All Photos</span>
              ${state.counts.sourceRootCount != null ? `<span class="tab-count">${state.counts.sourceRootCount}</span>` : ''}
            </button>
            <button type="button" role="tab" aria-selected="${state.view === 'dest'}"
              class="folder-tab ${state.view === 'dest' ? 'is-active' : ''}" data-view="dest">
              <span>Selected Folder</span>
              <span class="tab-count tab-count--green">${state.counts.destTotal}</span>
            </button>
          </nav>
        </header>

        <main class="ws-main">
          ${state.breadcrumbs.length > 1 ? `
            <nav class="breadcrumbs" aria-label="Folder path">
              ${state.breadcrumbs.map((crumb, idx) => `
                ${idx > 0 ? '<span class="breadcrumbs__sep">/</span>' : ''}
                <button type="button" class="breadcrumbs__item ${idx === state.breadcrumbs.length - 1 ? 'is-current' : ''}"
                  data-crumb-id="${escapeHtml(crumb.id)}">
                  ${escapeHtml(crumb.name)}
                </button>
              `).join('')}
            </nav>
          ` : ''}

          <div class="toolbar">
            <div class="toolbar__row">
              ${state.view === 'source' ? `
                <div class="filter-pills" role="group" aria-label="Filter photos">
                  <button type="button" class="pill ${state.filter === 'all' ? 'is-active' : ''}" data-filter="all">All</button>
                  <button type="button" class="pill ${state.filter === 'unselected' ? 'is-active' : ''}" data-filter="unselected">Not Selected</button>
                  <button type="button" class="pill ${state.filter === 'selected' ? 'is-active' : ''}" data-filter="selected">Selected</button>
                </div>
              ` : `
                <div class="dest-hint">
                  Copies saved in your <strong>Selected</strong> folder
                </div>
              `}

              <div class="toolbar__controls">
                <div class="search-wrap">
                  <input type="search" id="search-input" class="input input--sm" placeholder="Search filename..." value="${escapeHtml(state.searchQuery)}">
                </div>
                <select id="sort-select" class="select select--sm" aria-label="Sort photos">
                  <option value="name-asc" ${state.sortBy === 'name-asc' ? 'selected' : ''}>Name A–Z</option>
                  <option value="name-desc" ${state.sortBy === 'name-desc' ? 'selected' : ''}>Name Z–A</option>
                  <option value="date-asc" ${state.sortBy === 'date-asc' ? 'selected' : ''}>Oldest first</option>
                  <option value="date-desc" ${state.sortBy === 'date-desc' ? 'selected' : ''}>Newest first</option>
                </select>
                <button type="button" class="icon-btn icon-btn--bordered" id="btn-density"
                  title="${state.density === 'compact' ? 'Larger thumbnails' : 'Compact grid'}"
                  aria-label="Toggle grid density">
                  ${state.density === 'compact'
                    ? `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/></svg>`
                    : `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="5" height="5" rx="1"/><rect x="9.5" y="3" width="5" height="5" rx="1"/><rect x="16" y="3" width="5" height="5" rx="1"/><rect x="3" y="9.5" width="5" height="5" rx="1"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><rect x="16" y="9.5" width="5" height="5" rx="1"/><rect x="3" y="16" width="5" height="5" rx="1"/><rect x="9.5" y="16" width="5" height="5" rx="1"/><rect x="16" y="16" width="5" height="5" rx="1"/></svg>`
                  }
                </button>
              </div>
            </div>

            <div class="toolbar__subrow">
              <span id="result-summary" class="result-summary"></span>
              ${!state.loadingFolder && state.files.length > 0 ? `
                <button type="button" class="link-btn" id="btn-select-visible">
                  ${state.view === 'source' ? 'Select visible' : 'Select visible'}
                </button>
              ` : ''}
            </div>
          </div>

          <div id="gallery-body" class="gallery-body">
            ${state.loadingFolder ? renderSkeletonGrid() : ''}
            ${state.folderError ? `
              <div class="empty-state">
                <h3>Could not open folder</h3>
                <p>${escapeHtml(state.folderError)}</p>
                <button type="button" class="btn btn--primary" id="btn-retry-load">Try Again</button>
              </div>
            ` : ''}
          </div>
        </main>

        <div id="transfer-bar" class="transfer-bar" role="region" aria-label="Sync status"></div>
      </div>
    `;

    // Bind header & controls
    root.querySelector('#btn-back-admin')?.addEventListener('click', async () => {
      if (getPendingCount() > 0 || syncState.flushing) {
        await flushSyncQueue();
      }
      const adminToken = state.session?.returnAdminToken;
      if (adminToken) {
        saveSession({ role: 'admin', token: adminToken });
        onReturnAdmin();
      }
    });

    root.querySelector('#btn-refresh')?.addEventListener('click', () => {
      loadFolder(state.view, state.folderId);
    });

    root.querySelector('#btn-theme')?.addEventListener('click', () => {
      toggleTheme();
      render();
    });

    root.querySelector('#btn-logout')?.addEventListener('click', async () => {
      if (getPendingCount() > 0 || syncState.flushing) {
        showToast('Finishing pending sync before exiting…', 'info', 2000);
        await flushSyncQueue();
      }
      closeLightbox();
      clearSession();
      onLogout();
    });

    root.querySelectorAll('.folder-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const nextView = tab.dataset.view;
        if (nextView === state.view && state.breadcrumbs.length <= 1) return;
        loadFolder(nextView, null);
      });
    });

    root.querySelectorAll('.breadcrumbs__item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.crumbId;
        if (id && id !== state.folderId) {
          loadFolder(state.view, id);
        }
      });
    });

    root.querySelectorAll('.pill[data-filter]').forEach((pill) => {
      pill.addEventListener('click', () => {
        state.filter = pill.dataset.filter;
        state.visibleLimit = APP_CONFIG.renderChunkSize || 60;
        root.querySelectorAll('.pill[data-filter]').forEach((p) => p.classList.remove('is-active'));
        pill.classList.add('is-active');
        renderGridOnly();
      });
    });

    const searchInput = root.querySelector('#search-input');
    if (searchInput) {
      searchInput.addEventListener('input', debounce((e) => {
        state.searchQuery = e.target.value;
        state.visibleLimit = APP_CONFIG.renderChunkSize || 60;
        renderGridOnly();
      }, 160));
    }

    root.querySelector('#sort-select')?.addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      renderGridOnly();
    });

    root.querySelector('#btn-density')?.addEventListener('click', () => {
      setDensity(state.density === 'compact' ? 'comfortable' : 'compact');
      render();
    });

    root.querySelector('#btn-select-visible')?.addEventListener('click', () => {
      const visible = getFilteredFiles().slice(0, state.visibleLimit);
      if (state.view === 'source') {
        const unselected = visible.filter((f) => !f.isSelected);
        if (!unselected.length) {
          showToast('All visible photos are already selected.', 'info');
          return;
        }
        unselected.forEach((f) => toggleFileSelection(f));
      } else {
        visible.forEach((f) => state.checkedIds.add(f.id));
        syncDestChecksDom();
        updateSyncUI();
      }
    });

    root.querySelector('#btn-retry-load')?.addEventListener('click', () => {
      loadFolder(state.view, state.folderId);
    });

    if (!state.loadingFolder && !state.folderError) {
      renderGridOnly();
    }
    updateSyncUI();
  }

  activeCleanup = () => {
    destroyed = true;
    clearTimeout(syncState.idleTimer);
    window.removeEventListener('beforeunload', onBeforeUnload);
    closeLightbox();
    thumbLoader.destroy();
    if (tileObserver) tileObserver.disconnect();
    if (sentinelObserver) sentinelObserver.disconnect();
  };

  loadFolder('source', null);
}

function renderSkeletonGrid() {
  const cards = Array.from({ length: 12 }, () => `
    <div class="photo-card photo-card--skeleton">
      <div class="photo-card__media"><div class="photo-card__skeleton"></div></div>
      <div class="photo-card__caption"><span class="skel-line"></span></div>
    </div>
  `).join('');
  return `<div class="photo-grid photo-grid--${state.density}">${cards}</div>`;
}

export function showConfirmModal({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const modalRoot = document.getElementById('modal-root');
    if (!modalRoot) {
      resolve(window.confirm(message));
      return;
    }

    const close = (val) => {
      modalRoot.classList.remove('is-open');
      modalRoot.setAttribute('aria-hidden', 'true');
      modalRoot.innerHTML = '';
      resolve(val);
    };

    modalRoot.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-card modal-card--sm" role="dialog" aria-modal="true">
          <h2 class="modal-title">${escapeHtml(title)}</h2>
          <p class="modal-text">${escapeHtml(message)}</p>
          <div class="modal-actions">
            <button type="button" class="btn btn--ghost" id="modal-cancel">Cancel</button>
            <button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'}" id="modal-ok">
              ${escapeHtml(confirmLabel)}
            </button>
          </div>
        </div>
      </div>
    `;
    modalRoot.classList.add('is-open');
    modalRoot.setAttribute('aria-hidden', 'false');

    modalRoot.querySelector('#modal-cancel')?.addEventListener('click', () => close(false));
    modalRoot.querySelector('#modal-ok')?.addEventListener('click', () => close(true));
    modalRoot.querySelector('.modal-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) close(false);
    });
  });
}
