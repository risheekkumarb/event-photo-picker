/**
 * Admin & Uploader Mode View
 * - Events tab: add/edit/toggle/delete events, paste Drive folder links with live validation,
 *   auto-create Selected folder, copy shareable WhatsApp link, preview as selector
 * - Upload tab: pick an event + target subfolder (or create a subfolder), upload multiple
 *   photos/videos straight to Google Drive with per-file progress and retry
 * - Settings tab: update Admin password, check/edit Apps Script URL
 */
import { apiCall, getApiUrl, isDemoMode, setCustomApiUrl } from '../api.js';
import { clearSession, saveSession, state, toggleTheme } from '../state.js';
import {
  buildEventShareUrl,
  copyToClipboard,
  escapeHtml,
  formatFileSize,
  generateReadablePassword,
  readFileAsBase64,
  showToast,
  slugify
} from '../utils.js';
import { showConfirmModal } from './gallery.js';
import { moonIcon, sunIcon } from './gate.js';

export function renderAdminView(root, { onLogout, onOpenEventAsSelector }) {
  let activeTab = 'events'; // 'events' | 'upload' | 'settings'
  let events = [];
  let loadingEvents = true;
  let loadError = null;

  // Upload state
  let uploadEventId = '';
  let uploadFolderId = null;
  let uploadBreadcrumbs = [];
  let uploadSubfolders = [];
  let uploadQueue = []; // [{ id, file, status: 'pending'|'uploading'|'done'|'error', error }]
  let uploading = false;

  async function fetchEvents() {
    loadingEvents = true;
    loadError = null;
    render();
    try {
      const res = await apiCall('adminListEvents', {}, state.session.token);
      events = res.events || [];
      if (!uploadEventId && events.length) {
        uploadEventId = events[0].id;
      }
      loadingEvents = false;
      render();
      if (activeTab === 'upload' && uploadEventId) {
        await loadUploadSubfolders(uploadEventId, null);
      }
    } catch (err) {
      loadingEvents = false;
      if (err.code === 'AUTH_ERROR') {
        showToast(err.message || 'Admin session expired.', 'error');
        clearSession();
        onLogout();
        return;
      }
      loadError = err.message || 'Could not load events.';
      render();
    }
  }

  async function loadUploadSubfolders(eventId, folderId) {
    if (!eventId) return;
    try {
      const res = await apiCall('adminListSubfolders', { eventId, folderId }, state.session.token);
      uploadFolderId = res.folderId;
      uploadBreadcrumbs = res.breadcrumbs || [];
      uploadSubfolders = res.folders || [];
      if (activeTab === 'upload') render();
    } catch (err) {
      showToast(err.message || 'Could not list subfolders.', 'error');
    }
  }

  function render() {
    const demo = isDemoMode();
    root.innerHTML = `
      <div class="workspace-page">
        <header class="ws-header">
          <div class="ws-header__top">
            <div class="ws-brand">
              <h1 class="ws-title">Admin &amp; Uploader</h1>
              ${demo ? `<span class="badge badge--amber">Demo</span>` : ''}
            </div>
            <div class="ws-header__actions">
              <button type="button" class="icon-btn" id="admin-refresh" title="Refresh" aria-label="Refresh">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg>
              </button>
              <button type="button" class="icon-btn" id="admin-theme" title="Toggle theme" aria-label="Toggle theme">
                ${state.theme === 'dark' ? sunIcon() : moonIcon()}
              </button>
              <button type="button" class="btn btn--ghost btn--sm" id="admin-logout">Sign out</button>
            </div>
          </div>

          <nav class="folder-tabs" role="tablist">
            <button type="button" role="tab" class="folder-tab ${activeTab === 'events' ? 'is-active' : ''}" data-tab="events">
              Events <span class="tab-count">${events.length}</span>
            </button>
            <button type="button" role="tab" class="folder-tab ${activeTab === 'upload' ? 'is-active' : ''}" data-tab="upload">
              Upload Photos
            </button>
            <button type="button" role="tab" class="folder-tab ${activeTab === 'settings' ? 'is-active' : ''}" data-tab="settings">
              Settings
            </button>
          </nav>
        </header>

        <main class="ws-main admin-main">
          ${activeTab === 'events' ? renderEventsTab() : ''}
          ${activeTab === 'upload' ? renderUploadTab() : ''}
          ${activeTab === 'settings' ? renderSettingsTab() : ''}
        </main>
      </div>
    `;

    bindCommon();
    if (activeTab === 'events') bindEventsTab();
    if (activeTab === 'upload') bindUploadTab();
    if (activeTab === 'settings') bindSettingsTab();
  }

  function renderEventsTab() {
    if (loadingEvents) {
      return `<div class="empty-state"><p>Loading events from Google Drive...</p></div>`;
    }
    if (loadError) {
      return `
        <div class="empty-state">
          <h3>Could not load events</h3>
          <p>${escapeHtml(loadError)}</p>
          <button type="button" class="btn btn--primary" id="btn-retry-events">Retry</button>
        </div>
      `;
    }

    return `
      <div class="admin-section-head">
        <div>
          <h2>Configured Events</h2>
          <p class="muted">Paste Google Drive folder links, set a password, and share the link with family.</p>
        </div>
        <button type="button" class="btn btn--primary" id="btn-add-event">+ New Event</button>
      </div>

      ${!events.length ? `
        <div class="empty-state">
          <h3>No events yet</h3>
          <p>Create your first event by pasting a Google Drive folder link.</p>
          <button type="button" class="btn btn--primary" id="btn-add-event-empty">+ Create Event</button>
        </div>
      ` : `
        <div class="event-cards">
          ${events.map((ev) => {
            const shareUrl = buildEventShareUrl(ev.id);
            return `
              <article class="event-card">
                <div class="event-card__head">
                  <div>
                    <div class="event-card__title-row">
                      <h3>${escapeHtml(ev.name)}</h3>
                      <span class="badge ${ev.active ? 'badge--green' : 'badge--muted'}">
                        ${ev.active ? 'Active' : 'Closed'}
                      </span>
                    </div>
                    <div class="event-card__slug">Link slug: <code>?event=${escapeHtml(ev.id)}</code></div>
                  </div>
                  <div class="event-card__head-actions">
                    <button type="button" class="btn btn--primary btn--sm" data-open-event="${escapeHtml(ev.id)}">
                      Open Gallery
                    </button>
                    <button type="button" class="btn btn--ghost btn--sm" data-copy-link="${escapeHtml(shareUrl)}">
                      Copy Link
                    </button>
                  </div>
                </div>

                ${ev.folderError ? `<div class="callout callout--error">${escapeHtml(ev.folderError)}</div>` : ''}

                <div class="event-folders">
                  <div class="event-folder-box">
                    <span class="event-folder-box__label">Source Folder (All Photos)</span>
                    <strong class="event-folder-box__name">${escapeHtml(ev.sourceFolderName || ev.sourceFolderId || 'Not set')}</strong>
                    <span class="event-folder-box__count">${ev.sourceCount != null ? `${ev.sourceCount} files` : ''}</span>
                  </div>
                  <div class="event-folder-box event-folder-box--dest">
                    <span class="event-folder-box__label">Destination Folder (Selected)</span>
                    <strong class="event-folder-box__name">${escapeHtml(ev.destFolderName || ev.destFolderId || 'Auto-create on first open')}</strong>
                    <span class="event-folder-box__count">${ev.destCount != null ? `${ev.destCount} selected` : ''}</span>
                  </div>
                </div>

                <div class="event-card__foot">
                  <button type="button" class="btn btn--ghost btn--sm" data-upload-to="${escapeHtml(ev.id)}">Upload Photos</button>
                  <button type="button" class="btn btn--ghost btn--sm" data-edit-event="${escapeHtml(ev.id)}">Edit / Password</button>
                  <button type="button" class="btn btn--ghost btn--sm btn--danger-text" data-delete-event="${escapeHtml(ev.id)}">Remove</button>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      `}
    `;
  }

  function renderUploadTab() {
    if (!events.length) {
      return `
        <div class="empty-state">
          <h3>Create an event first</h3>
          <p>Add an event in the Events tab before uploading photos.</p>
        </div>
      `;
    }

    const doneCount = uploadQueue.filter((q) => q.status === 'done').length;
    const pendingCount = uploadQueue.filter((q) => q.status === 'pending' || q.status === 'error').length;

    return `
      <div class="admin-panel">
        <h2>Upload Photos to Google Drive</h2>
        <p class="muted">Upload directly from your phone or computer into an event's Source folder.</p>

        <div class="field">
          <label class="field__label" for="upload-event-select">Target Event</label>
          <select id="upload-event-select" class="select" ${uploading ? 'disabled' : ''}>
            ${events.map((ev) => `
              <option value="${escapeHtml(ev.id)}" ${ev.id === uploadEventId ? 'selected' : ''}>
                ${escapeHtml(ev.name)} (${escapeHtml(ev.sourceFolderName || ev.sourceFolderId)})
              </option>
            `).join('')}
          </select>
        </div>

        <div class="field">
          <div class="field__label-row">
            <label class="field__label">Destination Folder inside Source</label>
            <button type="button" class="link-btn" id="btn-new-subfolder" ${uploading ? 'disabled' : ''}>+ New Subfolder</button>
          </div>
          ${uploadBreadcrumbs.length ? `
            <nav class="breadcrumbs breadcrumbs--compact">
              ${uploadBreadcrumbs.map((c, idx) => `
                ${idx > 0 ? '<span class="breadcrumbs__sep">/</span>' : ''}
                <button type="button" class="breadcrumbs__item ${idx === uploadBreadcrumbs.length - 1 ? 'is-current' : ''}"
                  data-up-crumb="${escapeHtml(c.id)}" ${uploading ? 'disabled' : ''}>
                  ${escapeHtml(c.name)}
                </button>
              `).join('')}
            </nav>
          ` : ''}
          ${uploadSubfolders.length ? `
            <div class="subfolder-chips">
              ${uploadSubfolders.map((sf) => `
                <button type="button" class="pill" data-up-sub="${escapeHtml(sf.id)}" ${uploading ? 'disabled' : ''}>
                  &#128193; ${escapeHtml(sf.name)}
                </button>
              `).join('')}
            </div>
          ` : ''}
        </div>

        <label class="dropzone" id="upload-dropzone">
          <input type="file" id="upload-file-input" accept="image/*,video/*" multiple hidden ${uploading ? 'disabled' : ''}>
          <div class="dropzone__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
          </div>
          <strong>Tap to choose photos or drag &amp; drop here</strong>
          <span>Supports JPEG, PNG, HEIC, WebP &amp; short videos (recommended &lt; 20 MB per file via Apps Script)</span>
        </label>

        ${uploadQueue.length ? `
          <div class="upload-queue">
            <div class="upload-queue__head">
              <strong>Queue (${doneCount}/${uploadQueue.length} uploaded)</strong>
              <div class="upload-queue__actions">
                ${!uploading ? `<button type="button" class="btn btn--ghost btn--sm" id="btn-clear-queue">Clear</button>` : ''}
                ${pendingCount > 0 ? `
                  <button type="button" class="btn btn--primary btn--sm" id="btn-start-upload" ${uploading ? 'disabled' : ''}>
                    ${uploading ? 'Uploading...' : `Upload ${pendingCount} File${pendingCount === 1 ? '' : 's'}`}
                  </button>
                ` : ''}
              </div>
            </div>
            <ul class="upload-list">
              ${uploadQueue.map((item) => `
                <li class="upload-item upload-item--${item.status}">
                  <div class="upload-item__info">
                    <span class="upload-item__name">${escapeHtml(item.file.name)}</span>
                    <span class="upload-item__meta">${escapeHtml(formatFileSize(item.file.size))}${item.error ? ' · ' + escapeHtml(item.error) : ''}</span>
                  </div>
                  <span class="badge ${item.status === 'done' ? 'badge--green' : item.status === 'error' ? 'badge--red' : item.status === 'uploading' ? 'badge--amber' : 'badge--muted'}">
                    ${item.status === 'done' ? 'Uploaded' : item.status === 'uploading' ? 'Uploading...' : item.status === 'error' ? 'Failed' : 'Ready'}
                  </span>
                </li>
              `).join('')}
            </ul>
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderSettingsTab() {
    const apiUrl = getApiUrl();
    return `
      <div class="settings-grid">
        <section class="admin-panel">
          <h2>Change Admin Password</h2>
          <p class="muted">Update the password used to access Admin &amp; Uploader mode.</p>
          <form id="change-admin-pw-form" class="stack-form">
            <div class="field">
              <label class="field__label" for="cur-admin-pw">Current Admin Password</label>
              <input id="cur-admin-pw" type="password" class="input" required>
            </div>
            <div class="field">
              <label class="field__label" for="new-admin-pw">New Admin Password</label>
              <input id="new-admin-pw" type="password" class="input" minlength="4" required>
            </div>
            <button type="submit" class="btn btn--primary">Update Admin Password</button>
          </form>
        </section>

        <section class="admin-panel">
          <h2>Apps Script Connection</h2>
          <p class="muted">Connected Google Apps Script Web App endpoint.</p>
          <div class="field">
            <label class="field__label" for="settings-api-url">Web App URL</label>
            <input id="settings-api-url" type="url" class="input" value="${escapeHtml(apiUrl)}" placeholder="https://script.google.com/macros/s/.../exec">
            <p class="field__hint">To make this URL default for all family devices, paste it into <code>js/config.js</code> in your GitHub repository.</p>
          </div>
          <div class="callout-actions">
            <button type="button" class="btn btn--primary btn--sm" id="btn-test-conn">Save &amp; Test</button>
          </div>
        </section>
      </div>
    `;
  }

  function bindCommon() {
    root.querySelector('#admin-refresh')?.addEventListener('click', fetchEvents);
    root.querySelector('#admin-theme')?.addEventListener('click', () => {
      toggleTheme();
      render();
    });
    root.querySelector('#admin-logout')?.addEventListener('click', () => {
      clearSession();
      onLogout();
    });
    root.querySelectorAll('.folder-tab[data-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        activeTab = tab.dataset.tab;
        render();
        if (activeTab === 'upload' && uploadEventId && !uploadBreadcrumbs.length) {
          loadUploadSubfolders(uploadEventId, null);
        }
      });
    });
  }

  function bindEventsTab() {
    root.querySelector('#btn-retry-events')?.addEventListener('click', fetchEvents);
    root.querySelector('#btn-add-event')?.addEventListener('click', () => openEventModal(null));
    root.querySelector('#btn-add-event-empty')?.addEventListener('click', () => openEventModal(null));

    root.querySelectorAll('[data-copy-link]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ok = await copyToClipboard(btn.dataset.copyLink);
        showToast(ok ? 'Shareable event link copied!' : 'Could not copy link.', ok ? 'success' : 'error');
      });
    });

    root.querySelectorAll('[data-open-event]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const eventId = btn.dataset.openEvent;
        btn.disabled = true;
        btn.textContent = 'Opening...';
        try {
          const res = await apiCall('adminEventToken', { eventId }, state.session.token);
          const adminToken = state.session.token;
          saveSession({
            role: 'selector',
            token: res.token,
            event: res.event,
            returnAdminToken: adminToken
          });
          onOpenEventAsSelector();
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'Open Gallery';
          showToast(err.message || 'Could not open gallery.', 'error');
        }
      });
    });

    root.querySelectorAll('[data-upload-to]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uploadEventId = btn.dataset.uploadTo;
        uploadBreadcrumbs = [];
        uploadSubfolders = [];
        activeTab = 'upload';
        render();
        loadUploadSubfolders(uploadEventId, null);
      });
    });

    root.querySelectorAll('[data-edit-event]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ev = events.find((e) => e.id === btn.dataset.editEvent);
        if (ev) openEventModal(ev);
      });
    });

    root.querySelectorAll('[data-delete-event]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ev = events.find((e) => e.id === btn.dataset.deleteEvent);
        if (!ev) return;
        const ok = await showConfirmModal({
          title: `Remove "${ev.name}" from app?`,
          message: 'This only removes the event from the website list. Your Google Drive folders and photos will NOT be touched.',
          confirmLabel: 'Remove Event',
          danger: true
        });
        if (!ok) return;
        try {
          await apiCall('adminDeleteEvent', { eventId: ev.id }, state.session.token);
          showToast(`Removed "${ev.name}".`, 'success');
          fetchEvents();
        } catch (err) {
          showToast(err.message || 'Could not remove event.', 'error');
        }
      });
    });
  }

  function bindUploadTab() {
    root.querySelector('#upload-event-select')?.addEventListener('change', (e) => {
      uploadEventId = e.target.value;
      uploadFolderId = null;
      uploadBreadcrumbs = [];
      uploadSubfolders = [];
      loadUploadSubfolders(uploadEventId, null);
    });

    root.querySelectorAll('[data-up-crumb]').forEach((btn) => {
      btn.addEventListener('click', () => loadUploadSubfolders(uploadEventId, btn.dataset.upCrumb));
    });

    root.querySelectorAll('[data-up-sub]').forEach((btn) => {
      btn.addEventListener('click', () => loadUploadSubfolders(uploadEventId, btn.dataset.upSub));
    });

    root.querySelector('#btn-new-subfolder')?.addEventListener('click', async () => {
      const name = window.prompt('New subfolder name inside current folder:');
      if (!name || !name.trim()) return;
      try {
        await apiCall('adminCreateSubfolder', {
          eventId: uploadEventId,
          parentFolderId: uploadFolderId,
          name: name.trim()
        }, state.session.token);
        showToast(`Created folder "${name.trim()}".`, 'success');
        loadUploadSubfolders(uploadEventId, uploadFolderId);
      } catch (err) {
        showToast(err.message || 'Could not create subfolder.', 'error');
      }
    });

    const addFiles = (fileList) => {
      const incoming = Array.from(fileList || []).filter(
        (f) => f.type.startsWith('image/') || f.type.startsWith('video/')
      );
      if (!incoming.length) return;
      incoming.forEach((file) => {
        uploadQueue.push({
          id: 'q-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          file,
          status: 'pending',
          error: ''
        });
      });
      render();
    };

    const fileInput = root.querySelector('#upload-file-input');
    fileInput?.addEventListener('change', (e) => {
      addFiles(e.target.files);
      e.target.value = '';
    });

    const dropzone = root.querySelector('#upload-dropzone');
    if (dropzone) {
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        addFiles(e.dataTransfer?.files);
      });
    }

    root.querySelector('#btn-clear-queue')?.addEventListener('click', () => {
      uploadQueue = [];
      render();
    });

    root.querySelector('#btn-start-upload')?.addEventListener('click', runUploadQueue);
  }

  async function runUploadQueue() {
    if (uploading) return;
    uploading = true;
    render();
    let uploadedNow = 0;

    for (const item of uploadQueue) {
      if (item.status === 'done') continue;
      item.status = 'uploading';
      item.error = '';
      render();
      try {
        const base64Data = await readFileAsBase64(item.file);
        await apiCall('adminUploadFile', {
          eventId: uploadEventId,
          folderId: uploadFolderId,
          name: item.file.name,
          mimeType: item.file.type || 'image/jpeg',
          base64Data
        }, state.session.token);
        item.status = 'done';
        uploadedNow++;
      } catch (err) {
        item.status = 'error';
        item.error = err.message || 'Upload failed';
      }
      render();
    }

    uploading = false;
    render();
    if (uploadedNow > 0) {
      showToast(`Uploaded ${uploadedNow} file${uploadedNow === 1 ? '' : 's'} to Google Drive!`, 'success');
    }
  }

  function bindSettingsTab() {
    root.querySelector('#change-admin-pw-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const currentPassword = root.querySelector('#cur-admin-pw').value.trim();
      const newPassword = root.querySelector('#new-admin-pw').value.trim();
      try {
        await apiCall('adminChangePassword', { currentPassword, newPassword }, state.session.token);
        e.target.reset();
        showToast('Admin password updated!', 'success');
      } catch (err) {
        showToast(err.message || 'Could not update password.', 'error');
      }
    });

    root.querySelector('#btn-test-conn')?.addEventListener('click', async () => {
      const val = (root.querySelector('#settings-api-url')?.value || '').trim();
      if (!val) return;
      setCustomApiUrl(val);
      try {
        await apiCall('ping');
        showToast('Connected to Apps Script successfully!', 'success');
      } catch (err) {
        showToast(err.message || 'Connection failed.', 'error');
      }
    });
  }

  function openEventModal(existing) {
    const modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;
    const isEdit = Boolean(existing);

    const close = () => {
      modalRoot.classList.remove('is-open');
      modalRoot.setAttribute('aria-hidden', 'true');
      modalRoot.innerHTML = '';
    };

    modalRoot.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true">
          <div class="modal-head">
            <h2 class="modal-title">${isEdit ? 'Edit Event' : 'Create New Event'}</h2>
            <button type="button" class="icon-btn" id="ev-modal-close" aria-label="Close">&times;</button>
          </div>
          <form id="ev-form" class="stack-form">
            <div class="field">
              <label class="field__label" for="ev-name">Event Name</label>
              <input id="ev-name" class="input" required placeholder="e.g., Seemantham, Reception, Birthday"
                value="${escapeHtml(existing?.name || '')}">
            </div>

            <div class="field">
              <label class="field__label" for="ev-slug">Link Slug (URL)</label>
              <input id="ev-slug" class="input" required placeholder="seemantham"
                value="${escapeHtml(existing?.id || '')}">
              <p class="field__hint">Creates shareable link ending in <code>?event=&lt;slug&gt;</code></p>
            </div>

            <div class="field">
              <label class="field__label" for="ev-src">Source Google Drive Folder Link or ID</label>
              <div class="input-action-row">
                <input id="ev-src" class="input" required placeholder="https://drive.google.com/drive/folders/..."
                  value="${escapeHtml(existing?.sourceFolderId || '')}">
                <button type="button" class="btn btn--ghost btn--sm" id="btn-verify-src">Verify</button>
              </div>
              <div id="ev-src-status" class="field__status"></div>
            </div>

            <div class="field">
              <div class="field__label-row">
                <label class="field__label" for="ev-dest">Destination Folder (Selected Photos)</label>
                ${!isEdit ? `
                  <label class="checkbox-inline">
                    <input type="checkbox" id="ev-auto-dest" checked>
                    Auto-create next to Source
                  </label>
                ` : ''}
              </div>
              <div class="input-action-row">
                <input id="ev-dest" class="input" placeholder="Paste Drive folder link or leave blank to auto-create"
                  value="${escapeHtml(existing?.destFolderId || '')}">
                <button type="button" class="btn btn--ghost btn--sm" id="btn-verify-dest">Verify</button>
              </div>
              <div id="ev-dest-status" class="field__status"></div>
            </div>

            <div class="field">
              <div class="field__label-row">
                <label class="field__label" for="ev-pw">Event Password ${isEdit ? '(leave blank to keep current)' : ''}</label>
                <button type="button" class="link-btn" id="btn-gen-pw">Generate</button>
              </div>
              <input id="ev-pw" type="text" class="input" ${isEdit ? '' : 'required'}
                placeholder="${isEdit ? 'Enter new password to change' : 'e.g., seemantham2026'}">
            </div>

            <label class="checkbox-inline">
              <input type="checkbox" id="ev-active" ${existing?.active === false ? '' : 'checked'}>
              Event is active (guests can sign in with the password)
            </label>

            <div id="ev-form-error" class="form-error" hidden></div>

            <div class="modal-actions">
              <button type="button" class="btn btn--ghost" id="ev-cancel">Cancel</button>
              <button type="submit" class="btn btn--primary" id="ev-save">
                ${isEdit ? 'Save Changes' : 'Create Event'}
              </button>
            </div>
          </form>
        </div>
      </div>
    `;

    modalRoot.classList.add('is-open');
    modalRoot.setAttribute('aria-hidden', 'false');

    const nameInput = modalRoot.querySelector('#ev-name');
    const slugInput = modalRoot.querySelector('#ev-slug');
    let slugEdited = isEdit;
    slugInput.addEventListener('input', () => { slugEdited = true; });
    nameInput.addEventListener('input', () => {
      if (!slugEdited) slugInput.value = slugify(nameInput.value);
    });

    modalRoot.querySelector('#btn-gen-pw')?.addEventListener('click', () => {
      modalRoot.querySelector('#ev-pw').value = generateReadablePassword();
    });

    const verifyFolder = async (inputSel, statusSel) => {
      const val = modalRoot.querySelector(inputSel).value.trim();
      const statusEl = modalRoot.querySelector(statusSel);
      if (!val) {
        statusEl.textContent = '';
        return;
      }
      statusEl.className = 'field__status';
      statusEl.textContent = 'Checking folder in Google Drive...';
      try {
        const res = await apiCall('adminValidateFolder', { input: val }, state.session.token);
        const f = res.folder;
        statusEl.className = 'field__status field__status--ok';
        statusEl.textContent = `\u2713 ${f.name} (${f.mediaCount} photos/videos, ${f.subfolderCount} subfolders)`;
      } catch (err) {
        statusEl.className = 'field__status field__status--err';
        statusEl.textContent = err.message || 'Folder could not be verified.';
      }
    };

    modalRoot.querySelector('#btn-verify-src')?.addEventListener('click', () => verifyFolder('#ev-src', '#ev-src-status'));
    modalRoot.querySelector('#btn-verify-dest')?.addEventListener('click', () => verifyFolder('#ev-dest', '#ev-dest-status'));
    modalRoot.querySelector('#ev-modal-close')?.addEventListener('click', close);
    modalRoot.querySelector('#ev-cancel')?.addEventListener('click', close);
    modalRoot.querySelector('.modal-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) close();
    });

    modalRoot.querySelector('#ev-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const saveBtn = modalRoot.querySelector('#ev-save');
      const errEl = modalRoot.querySelector('#ev-form-error');
      errEl.hidden = true;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';

      const autoCreate = modalRoot.querySelector('#ev-auto-dest')?.checked || false;
      try {
        await apiCall('adminSaveEvent', {
          existingId: existing ? existing.id : '',
          name: nameInput.value.trim(),
          slug: slugInput.value.trim(),
          sourceFolderInput: modalRoot.querySelector('#ev-src').value.trim(),
          destFolderInput: modalRoot.querySelector('#ev-dest').value.trim(),
          autoCreateDest: autoCreate,
          password: modalRoot.querySelector('#ev-pw').value.trim(),
          active: modalRoot.querySelector('#ev-active').checked
        }, state.session.token);
        close();
        showToast(isEdit ? 'Event updated!' : 'Event created!', 'success');
        fetchEvents();
      } catch (err) {
        errEl.textContent = err.message || 'Could not save event.';
        errEl.hidden = false;
        saveBtn.disabled = false;
        saveBtn.textContent = isEdit ? 'Save Changes' : 'Create Event';
      }
    });
  }

  fetchEvents();
}
