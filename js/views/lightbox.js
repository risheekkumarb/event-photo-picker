/**
 * Full-Screen Mobile-First Cinema Lightbox
 * - Swipe left/right on touch screens + keyboard arrows / Escape / Space (toggle select)
 * - Double-tap or button 2x zoom & drag-pan
 * - Preloads next 2 and previous 1 HD previews for instant flipping
 * - Instant (0ms optimistic) Select & Deselect in BOTH All Photos and Selected Folder
 * - Live subtle batch-sync status badge (no blocking per-photo network wait!)
 * - View + Select only (no download button)
 */
import { fetchPreviewImage, getCachedThumb } from '../api.js';
import { formatDuration, formatFileSize } from '../utils.js';

let activeLightbox = null;

export function closeLightbox() {
  if (!activeLightbox) return;
  activeLightbox.cleanup();
  activeLightbox = null;
}

export function refreshLightboxState() {
  if (activeLightbox) {
    activeLightbox.refresh();
  }
}

export function openLightbox({
  files,
  startIndex,
  view,
  getToken,
  getSyncSummary,
  onToggleSelect,
  onFlushSync
}) {
  closeLightbox();
  const root = document.getElementById('lightbox-root');
  if (!root || !files.length) return;

  let index = Math.max(0, Math.min(startIndex, files.length - 1));
  let zoomed = false;
  let panX = 0;
  let panY = 0;
  let loadSeq = 0;

  // Touch gesture state
  let touchStartX = 0;
  let touchStartY = 0;
  let touchLastX = 0;
  let touchLastY = 0;
  let lastTapTime = 0;
  let isSwiping = false;

  document.body.classList.add('no-scroll');
  root.classList.add('is-open');
  root.setAttribute('aria-hidden', 'false');

  root.innerHTML = `
    <div class="lb-backdrop">
      <header class="lb-topbar">
        <button type="button" class="lb-icon-btn" id="lb-close" aria-label="Close preview">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
        <div class="lb-meta">
          <div class="lb-filename" id="lb-filename"></div>
          <div class="lb-submeta" id="lb-submeta"></div>
        </div>
        <button type="button" class="lb-icon-btn" id="lb-zoom" aria-label="Toggle zoom" title="Zoom (Z)">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/></svg>
        </button>
      </header>

      <div class="lb-stage" id="lb-stage">
        <button type="button" class="lb-nav lb-nav--prev" id="lb-prev" aria-label="Previous photo">
          <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
        </button>

        <div class="lb-img-wrap" id="lb-img-wrap">
          <div class="lb-spinner" id="lb-spinner" hidden></div>
          <img class="lb-img" id="lb-img" alt="" draggable="false">
          <div class="lb-video-badge" id="lb-video-badge" hidden></div>
        </div>

        <button type="button" class="lb-nav lb-nav--next" id="lb-next" aria-label="Next photo">
          <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
        </button>
      </div>

      <footer class="lb-bottombar">
        <div class="lb-counter-wrap">
          <div class="lb-counter" id="lb-counter"></div>
          <div class="lb-sync-status" id="lb-sync-status"></div>
        </div>
        <div class="lb-action-slot" id="lb-action-slot"></div>
      </footer>
    </div>
  `;

  const imgEl = root.querySelector('#lb-img');
  const spinnerEl = root.querySelector('#lb-spinner');
  const filenameEl = root.querySelector('#lb-filename');
  const submetaEl = root.querySelector('#lb-submeta');
  const counterEl = root.querySelector('#lb-counter');
  const syncStatusEl = root.querySelector('#lb-sync-status');
  const actionSlotEl = root.querySelector('#lb-action-slot');
  const videoBadgeEl = root.querySelector('#lb-video-badge');
  const stageEl = root.querySelector('#lb-stage');
  const prevBtn = root.querySelector('#lb-prev');
  const nextBtn = root.querySelector('#lb-next');

  function applyTransform(extraX = 0) {
    if (zoomed) {
      imgEl.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(2.1)`;
    } else {
      imgEl.style.transform = extraX ? `translate3d(${extraX}px, 0, 0)` : '';
    }
  }

  function resetZoom() {
    zoomed = false;
    panX = 0;
    panY = 0;
    imgEl.classList.remove('is-zoomed');
    applyTransform();
  }

  function toggleZoom() {
    zoomed = !zoomed;
    panX = 0;
    panY = 0;
    imgEl.classList.toggle('is-zoomed', zoomed);
    applyTransform();
  }

  function renderSyncStatus() {
    if (!getSyncSummary) {
      syncStatusEl.innerHTML = '';
      return;
    }
    const s = getSyncSummary();
    if (s.syncing) {
      syncStatusEl.innerHTML = `<span class="lb-sync-dot lb-sync-dot--busy"></span> Syncing ${s.inFlight}…`;
    } else if (s.pending > 0) {
      syncStatusEl.innerHTML = `
        <button type="button" class="lb-sync-link" id="lb-sync-now">
          <span class="lb-sync-dot lb-sync-dot--queued"></span> ${s.pending} queued &middot; Sync now
        </button>
      `;
      syncStatusEl.querySelector('#lb-sync-now')?.addEventListener('click', () => {
        if (onFlushSync) onFlushSync();
      });
    } else {
      syncStatusEl.innerHTML = '';
    }
  }

  function renderActionBar(file) {
    renderSyncStatus();
    if (!file) return;

    if (file.isSelected) {
      const pendingLabel = file.syncState === 'pending-copy' ? 'Queued' : 'Selected';
      actionSlotEl.innerHTML = `
        <div class="lb-selected-group">
          <span class="lb-selected-pill ${file.syncState === 'pending-copy' ? 'lb-selected-pill--queued' : ''}">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
            ${pendingLabel}
          </span>
          <button type="button" class="btn btn--lb-deselect" id="lb-toggle-btn">
            Deselect
          </button>
        </div>
      `;
    } else {
      actionSlotEl.innerHTML = `
        <button type="button" class="btn btn--primary" id="lb-toggle-btn">
          Select Photo
        </button>
      `;
    }

    actionSlotEl.querySelector('#lb-toggle-btn')?.addEventListener('click', handleToggleCurrent);
  }

  function handleToggleCurrent() {
    const file = files[index];
    if (!file) return;
    onToggleSelect(file);
    // In Selected Folder view, if deselected we keep it visible with "Select Photo" (undo!)
    // until user leaves or refreshes so accidental taps can be undone in 1 tap.
    renderActionBar(file);
  }

  function preloadNeighbors() {
    const token = getToken();
    if (!token) return;
    [index + 1, index + 2, index - 1].forEach((i) => {
      if (i >= 0 && i < files.length) {
        fetchPreviewImage(files[i].id, token, 1600).catch(() => {});
      }
    });
  }

  async function showCurrent() {
    const file = files[index];
    if (!file) return;
    const seq = ++loadSeq;
    resetZoom();

    filenameEl.textContent = file.name;
    const dims = file.width && file.height ? `${file.width} × ${file.height}` : '';
    const size = formatFileSize(file.size);
    submetaEl.textContent = [size, dims].filter(Boolean).join(' · ');
    counterEl.textContent = `${index + 1} / ${files.length}`;

    prevBtn.disabled = index === 0;
    nextBtn.disabled = index === files.length - 1;

    const isVideo = String(file.mimeType || '').startsWith('video/');
    if (isVideo) {
      videoBadgeEl.hidden = false;
      videoBadgeEl.textContent = 'Video preview' + (file.durationMillis ? ' · ' + formatDuration(file.durationMillis) : '');
    } else {
      videoBadgeEl.hidden = true;
    }

    renderActionBar(file);

    // Immediately show cached thumbnail while HD preview loads
    const thumb = getCachedThumb(file.id);
    if (thumb) {
      imgEl.src = thumb;
      imgEl.classList.add('is-loaded');
    } else {
      imgEl.removeAttribute('src');
      imgEl.classList.remove('is-loaded');
    }
    spinnerEl.hidden = false;

    try {
      const token = getToken();
      const hdUrl = await fetchPreviewImage(file.id, token, 1600);
      if (seq !== loadSeq) return;
      if (hdUrl) {
        imgEl.src = hdUrl;
        imgEl.classList.add('is-loaded');
      }
    } catch (_) {
      // Keep thumbnail fallback if HD fails
    } finally {
      if (seq === loadSeq) {
        spinnerEl.hidden = true;
        preloadNeighbors();
      }
    }
  }

  function go(delta) {
    const next = index + delta;
    if (next < 0 || next >= files.length) return;
    index = next;
    showCurrent();
  }

  // Controls
  root.querySelector('#lb-close').addEventListener('click', closeLightbox);
  root.querySelector('#lb-zoom').addEventListener('click', toggleZoom);
  prevBtn.addEventListener('click', () => go(-1));
  nextBtn.addEventListener('click', () => go(1));

  // Keyboard shortcuts
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeLightbox();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      go(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      go(-1);
    } else if (e.key === ' ') {
      e.preventDefault();
      handleToggleCurrent();
    } else if (e.key === 'z' || e.key === 'Z') {
      e.preventDefault();
      toggleZoom();
    }
  };
  window.addEventListener('keydown', onKeyDown);

  // Double-click zoom on desktop
  imgEl.addEventListener('dblclick', (e) => {
    e.preventDefault();
    toggleZoom();
  });

  // Touch swipe & pan on mobile
  stageEl.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    touchStartX = touchLastX = t.clientX;
    touchStartY = touchLastY = t.clientY;
    isSwiping = !zoomed;
  }, { passive: true });

  stageEl.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartX;
    const dy = t.clientY - touchStartY;

    if (zoomed) {
      e.preventDefault();
      panX += t.clientX - touchLastX;
      panY += t.clientY - touchLastY;
      touchLastX = t.clientX;
      touchLastY = t.clientY;
      applyTransform();
    } else if (isSwiping && Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
      applyTransform(dx * 0.45);
    }
  }, { passive: false });

  stageEl.addEventListener('touchend', (e) => {
    const now = Date.now();
    const dx = (e.changedTouches[0]?.clientX || touchStartX) - touchStartX;
    const dy = (e.changedTouches[0]?.clientY || touchStartY) - touchStartY;

    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      if (now - lastTapTime < 280) {
        toggleZoom();
        lastTapTime = 0;
        return;
      }
      lastTapTime = now;
      return;
    }

    if (!zoomed && isSwiping) {
      if (dx < -55) {
        go(1);
      } else if (dx > 55) {
        go(-1);
      } else {
        applyTransform(0);
      }
    }
    isSwiping = false;
  }, { passive: true });

  showCurrent();

  activeLightbox = {
    refresh() {
      if (files[index]) {
        renderActionBar(files[index]);
      }
    },
    cleanup() {
      window.removeEventListener('keydown', onKeyDown);
      document.body.classList.remove('no-scroll');
      root.classList.remove('is-open');
      root.setAttribute('aria-hidden', 'true');
      root.innerHTML = '';
    }
  };
}
