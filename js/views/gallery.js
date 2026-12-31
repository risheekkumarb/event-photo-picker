/**
 * Selector Workspace View (Mobile-First Dual-Folder Photo Picker)
 * - Navigate both Source Folder ("All Photos") and Destination Folder ("Selected")
 * - Full subfolder breadcrumb navigation inside both folders
 * - Lazy-loaded batched thumbnails via IntersectionObserver (handles 840+ DSLR photos smoothly)
 * - Filter (All / Not Selected / Selected), Sort, Filename Search, Density toggle
 * - Floating bottom batch Copy / Remove bar with live progress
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
import { closeLightbox, openLightbox } from './lightbox.js';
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
  let transferBusy = false;
  let transferProgress = null; // { done, total, verb }
  let destroyed = false;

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
      state.files = res.files || [];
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

  async function copyFileIds(ids) {
    if (!ids.length || transferBusy) return;
    transferBusy = true;
    const batchSize = APP_CONFIG.transferBatchSize || 5;
    let copiedTotal = 0;
    let skippedTotal = 0;
    let failedTotal = 0;

    transferProgress = { done: 0, total: ids.length, verb: 'Copying' };
    renderTransferBar();

    try {
      for (let i = 0; i < ids.length; i += batchSize) {
        const slice = ids.slice(i, i + batchSize);
        const res = await apiCall('copyFiles', { fileIds: slice }, state.session.token);
        if (destroyed) return;

        (res.copied || []).forEach((item) => {
          copiedTotal++;
          const f = state.files.find((x) => x.id === item.sourceId);
          if (f) {
            f.isSelected = true;
            f.destFileId = item.destId;
          }
          state.checkedIds.delete(item.sourceId);
        });
        (res.skipped || []).forEach((item) => {
          skippedTotal++;
          const f = state.files.find((x) => x.id === item.sourceId);
          if (f) {
            f.isSelected = true;
            f.destFileId = item.destId;
          }
          state.checkedIds.delete(item.sourceId);
        });
        failedTotal += (res.failed || []).length;
        if (res.destTotal != null) {
          state.counts.destTotal = res.destTotal;
        }

        transferProgress = {
          done: Math.min(i + slice.length, ids.length),
          total: ids.length,
          verb: 'Copying'
        };
        renderTransferBar();
      }

      if (copiedTotal > 0) {
        showToast(
          `Copied ${copiedTotal} photo${copiedTotal === 1 ? '' : 's'} to Selected folder` +
          (skippedTotal ? ` (${skippedTotal} already selected)` : ''),
          'success'
        );
      } else if (skippedTotal > 0) {
        showToast('All selected photos are already in the Selected folder.', 'info');
      }
      if (failedTotal > 0) {
        showToast(`${failedTotal} photo(s) could not be copied. Please retry.`, 'error');
      }
    } catch (err) {
      showToast(err.message || 'Transfer failed.', 'error');
    } finally {
      transferBusy = false;
      transferProgress = null;
      if (!destroyed) render();
    }
  }

  async function removeFileIds(ids) {
    if (!ids.length || transferBusy) return false;
    const confirmed = await showConfirmModal({
      title: `Remove ${ids.length} photo${ids.length === 1 ? '' : 's'} from Selected?`,
      message: 'This moves the copied photo(s) in the Selected folder to Google Drive Trash. Your original photos in the Source folder stay completely safe.',
      confirmLabel: 'Remove from Selected',
      danger: true
    });
    if (!confirmed) return false;

    transferBusy = true;
    const batchSize = APP_CONFIG.transferBatchSize || 5;
    let removedCount = 0;
    const removedSet = new Set();

    transferProgress = { done: 0, total: ids.length, verb: 'Removing' };
    renderTransferBar();

    try {
      for (let i = 0; i < ids.length; i += batchSize) {
        const slice = ids.slice(i, i + batchSize);
        const res = await apiCall('removeFiles', { fileIds: slice }, state.session.token);
        if (destroyed) return false;
        (res.removed || []).forEach((item) => {
          removedCount++;
          removedSet.add(item.id);
          state.checkedIds.delete(item.id);
        });
        if (res.destTotal != null) {
          state.counts.destTotal = res.destTotal;
        }
        transferProgress = {
          done: Math.min(i + slice.length, ids.length),
          total: ids.length,
          verb: 'Removing'
        };
        renderTransferBar();
      }

      if (removedCount > 0) {
        state.files = state.files.filter((f) => !removedSet.has(f.id));
        showToast(`Removed ${removedCount} photo${removedCount === 1 ? '' : 's'} from Selected.`, 'success');
      }
      return removedCount > 0;
    } catch (err) {
      showToast(err.message || 'Could not remove photos.', 'error');
      return false;
    } finally {
      transferBusy = false;
      transferProgress = null;
      if (!destroyed) render();
    }
  }

  function renderTransferBar() {
    const bar = root.querySelector('#transfer-bar');
    if (!bar) return;

    const count = state.checkedIds.size;
    if (!transferProgress && count === 0) {
      bar.classList.remove('is-visible');
      bar.innerHTML = '';
      return;
    }

    bar.classList.add('is-visible');
    if (transferProgress) {
      const pct = Math.round((transferProgress.done / Math.max(1, transferProgress.total)) * 100);
      bar.innerHTML = `
        <div class="transfer-bar__progress">
          <div class="transfer-bar__progress-head">
            <span>${escapeHtml(transferProgress.verb)} ${transferProgress.done} of ${transferProgress.total}...</span>
            <span>${pct}%</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>
      `;
      return;
    }

    bar.innerHTML = `
      <div class="transfer-bar__inner">
        <div class="transfer-bar__info">
          <strong>${count}</strong> <span>selected</span>
          <button type="button" class="link-btn" id="btn-clear-checked">Clear</button>
        </div>
        ${state.view === 'source'
          ? `<button type="button" class="btn btn--primary" id="btn-transfer-action">
               Copy to Selected &rarr;
             </button>`
          : `<button type="button" class="btn btn--danger" id="btn-transfer-action">
               Remove Selected
             </button>`
        }
      </div>
    `;

    bar.querySelector('#btn-clear-checked')?.addEventListener('click', () => {
      state.checkedIds.clear();
      syncSelectionDom();
      renderTransferBar();
    });

    bar.querySelector('#btn-transfer-action')?.addEventListener('click', () => {
      const ids = Array.from(state.checkedIds);
      if (state.view === 'source') {
        copyFileIds(ids);
      } else {
        removeFileIds(ids);
      }
    });
  }

  function syncSelectionDom() {
    root.querySelectorAll('.photo-card').forEach((card) => {
      const id = card.dataset.id;
      const checked = state.checkedIds.has(id);
      card.classList.toggle('is-checked', checked);
      const cb = card.querySelector('.photo-card__check');
      if (cb) cb.setAttribute('aria-pressed', checked ? 'true' : 'false');
    });
  }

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
        countInfo.textContent = `Showing ${visible.length} of ${filtered.length} photos · ${selectedInView} already selected in this folder`;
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
            ? 'Switch to All Photos, pick your favorites, and tap Copy to Selected.'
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
          const isChecked = state.checkedIds.has(file.id);
          const isVideo = String(file.mimeType || '').startsWith('video/');
          const showSelectedBadge = state.view === 'source' && file.isSelected;
          return `
            <article class="photo-card ${isChecked ? 'is-checked' : ''} ${showSelectedBadge ? 'is-already-selected' : ''}"
              data-id="${escapeHtml(file.id)}" data-idx="${idx}">
              <div class="photo-card__media" role="button" tabindex="0" aria-label="View ${escapeHtml(file.name)}">
                <div class="photo-card__skeleton"></div>
                <img class="photo-card__img" alt="${escapeHtml(file.name)}" loading="lazy" decoding="async">
                ${isVideo ? `<span class="media-badge media-badge--video">&#9654; ${file.durationMillis ? escapeHtml(formatDuration(file.durationMillis)) : 'Video'}</span>` : ''}
                ${showSelectedBadge ? `<span class="media-badge media-badge--selected">&#10003; Selected</span>` : ''}
              </div>
              <button type="button" class="photo-card__check" aria-pressed="${isChecked ? 'true' : 'false'}"
                aria-label="${isChecked ? 'Deselect' : 'Select'} ${escapeHtml(file.name)}"
                title="${state.view === 'source' ? (file.isSelected ? 'Already in Selected folder' : 'Select for copy') : 'Select to remove'}">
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
        if (state.checkedIds.has(id)) {
          state.checkedIds.delete(id);
        } else {
          state.checkedIds.add(id);
        }
        syncSelectionDom();
        renderTransferBar();
      });

      const openPreview = () => {
        openLightbox({
          files: filtered.slice(),
          startIndex: idx,
          view: state.view,
          getToken: () => state.session && state.session.token,
          onCopySingle: async (file) => {
            await copyFileIds([file.id]);
            file.isSelected = true;
          },
          onRemoveSingle: async (file) => {
            return removeFileIds([file.id]);
          }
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
                <button type="button" class="link-btn" id="btn-select-visible">Select visible</button>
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

        <div id="transfer-bar" class="transfer-bar" role="region" aria-label="Selection actions"></div>
      </div>
    `;

    // Bind header & controls
    root.querySelector('#btn-back-admin')?.addEventListener('click', () => {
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

    root.querySelector('#btn-logout')?.addEventListener('click', () => {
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
      const targets = state.view === 'source'
        ? visible.filter((f) => !f.isSelected)
        : visible;
      if (!targets.length) {
        showToast('All visible photos are already selected.', 'info');
        return;
      }
      targets.forEach((f) => state.checkedIds.add(f.id));
      syncSelectionDom();
      renderTransferBar();
    });

    root.querySelector('#btn-retry-load')?.addEventListener('click', () => {
      loadFolder(state.view, state.folderId);
    });

    if (!state.loadingFolder && !state.folderError) {
      renderGridOnly();
    }
    renderTransferBar();
  }

  activeCleanup = () => {
    destroyed = true;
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
