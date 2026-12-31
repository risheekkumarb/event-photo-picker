/**
 * Landing / Password Gate View
 * - Selector tab: enter Event Password (or open via ?event=<slug> link)
 * - Admin / Uploader tab: enter Admin Password
 * - Setup helper + Interactive Demo Mode when backend URL is not yet set
 */
import { APP_CONFIG } from '../config.js';
import {
  apiCall,
  getApiUrl,
  isConfigured,
  isDemoMode,
  setCustomApiUrl,
  setDemoMode
} from '../api.js';
import { saveSession, state, toggleTheme } from '../state.js';
import { escapeHtml, showToast } from '../utils.js';

export async function renderGateView(root, { onAuthenticated }) {
  const params = new URLSearchParams(window.location.search);
  const slugParam = params.get('event') || APP_CONFIG.defaultEventSlug || '';

  let mode = params.get('mode') === 'admin' ? 'admin' : 'selector';
  let eventMeta = null;
  let showSetupBox = !isConfigured();

  const render = () => {
    const configured = isConfigured();
    const demo = isDemoMode();
    const apiUrl = getApiUrl();

    root.innerHTML = `
      <div class="gate-page">
        <header class="gate-topbar">
          <div class="brand-pill">
            <span class="brand-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="5" width="18" height="14" rx="3"></rect>
                <circle cx="12" cy="12" r="3.2"></circle>
                <circle cx="17.5" cy="8.5" r="0.8" fill="currentColor"></circle>
              </svg>
            </span>
            <span>${escapeHtml(APP_CONFIG.appName)}</span>
          </div>
          <div class="gate-topbar-actions">
            ${demo ? `<span class="badge badge--amber">Demo Mode</span>` : ''}
            <button type="button" class="icon-btn" id="gate-theme-btn" title="Toggle light/dark theme" aria-label="Toggle theme">
              ${state.theme === 'dark' ? sunIcon() : moonIcon()}
            </button>
          </div>
        </header>

        <main class="gate-main">
          <section class="gate-card">
            <div class="gate-hero">
              ${eventMeta && mode === 'selector'
                ? `<span class="eyebrow">Event Gallery</span>
                   <h1 class="gate-title">${escapeHtml(eventMeta.name)}</h1>
                   <p class="gate-subtitle">Enter the event password to browse photos and pick your favorites.</p>`
                : mode === 'admin'
                  ? `<span class="eyebrow">Organizer Access</span>
                     <h1 class="gate-title">Admin &amp; Uploader</h1>
                     <p class="gate-subtitle">Manage event folder links, passwords, and upload new photos to Google Drive.</p>`
                  : `<span class="eyebrow">Private Event Selection</span>
                     <h1 class="gate-title">Select Event Photos</h1>
                     <p class="gate-subtitle">Enter the password shared with you to view photos and copy favorites to the selected folder.</p>`
              }
            </div>

            <div class="mode-switch" role="tablist" aria-label="Access mode">
              <button type="button" role="tab" aria-selected="${mode === 'selector'}"
                class="mode-switch__btn ${mode === 'selector' ? 'is-active' : ''}" data-mode="selector">
                Select Photos
              </button>
              <button type="button" role="tab" aria-selected="${mode === 'admin'}"
                class="mode-switch__btn ${mode === 'admin' ? 'is-active' : ''}" data-mode="admin">
                Admin / Uploader
              </button>
            </div>

            ${!configured ? `
              <div class="callout callout--amber">
                <strong>First-time setup needed</strong>
                <p>Connect your Google Apps Script Web App URL below to link Google Drive, or preview everything right now in Demo Mode.</p>
                <div class="callout-actions">
                  <button type="button" class="btn btn--primary btn--sm" id="btn-start-demo">
                    Try Seemantham Demo
                  </button>
                  <button type="button" class="btn btn--ghost btn--sm" id="btn-toggle-setup">
                    Connect Apps Script URL
                  </button>
                </div>
              </div>
            ` : ''}

            ${demo ? `
              <div class="callout callout--info">
                <div class="callout-row">
                  <div>
                    <strong>Interactive Demo Active</strong>
                    <p>Selector password: <code>seemantham</code> &middot; Admin password: <code>demo</code></p>
                  </div>
                  <button type="button" class="btn btn--ghost btn--sm" id="btn-exit-demo">Exit Demo</button>
                </div>
              </div>
            ` : ''}

            <form id="gate-form" class="gate-form" autocomplete="on">
              <div class="field">
                <label class="field__label" for="gate-password">
                  ${mode === 'admin' ? 'Admin Password' : 'Event Password'}
                </label>
                <div class="input-wrap">
                  <input
                    id="gate-password"
                    type="password"
                    class="input"
                    placeholder="${mode === 'admin' ? 'Enter admin password' : 'Enter event password'}"
                    autocomplete="current-password"
                    required
                    ${!configured ? 'disabled' : ''}
                  >
                  <button type="button" class="input-suffix-btn" id="toggle-pw-vis" aria-label="Show password">
                    Show
                  </button>
                </div>
              </div>

              <div id="gate-error" class="form-error" hidden></div>

              <button type="submit" class="btn btn--primary btn--full btn--lg" id="gate-submit" ${!configured ? 'disabled' : ''}>
                ${mode === 'admin' ? 'Open Admin Dashboard' : 'Unlock Photo Gallery'}
              </button>
            </form>

            ${slugParam && eventMeta && mode === 'selector' ? `
              <div class="gate-link-note">
                Opened direct link for <strong>${escapeHtml(eventMeta.name)}</strong>.
                <button type="button" class="link-btn" id="btn-clear-slug">Use a different event password</button>
              </div>
            ` : ''}

            <div class="gate-footer-bar">
              <button type="button" class="link-btn" id="btn-setup-drawer">
                ${showSetupBox ? 'Hide backend settings' : (apiUrl ? 'Backend connected \u2713' : 'Configure Apps Script URL')}
              </button>
              ${!demo && configured ? `<button type="button" class="link-btn" id="btn-switch-demo">Try Demo</button>` : ''}
            </div>

            ${showSetupBox ? `
              <div class="setup-box">
                <label class="field__label" for="setup-api-url">Google Apps Script Web App URL</label>
                <input id="setup-api-url" type="url" class="input input--sm"
                  placeholder="https://script.google.com/macros/s/.../exec"
                  value="${escapeHtml(apiUrl)}">
                <p class="field__hint">
                  Deploy <code>apps-script/Code.gs</code> as a Web App (Execute as: Me, Access: Anyone) and paste the URL here for this browser — or save it permanently in <code>js/config.js</code>.
                </p>
                <div class="setup-box__actions">
                  <button type="button" class="btn btn--primary btn--sm" id="btn-save-api-url">Save &amp; Test Connection</button>
                  ${apiUrl ? `<button type="button" class="btn btn--ghost btn--sm" id="btn-clear-api-url">Clear</button>` : ''}
                </div>
              </div>
            ` : ''}
          </section>
        </main>
      </div>
    `;

    bindEvents();
  };

  const bindEvents = () => {
    root.querySelector('#gate-theme-btn')?.addEventListener('click', () => {
      toggleTheme();
      render();
    });

    root.querySelectorAll('.mode-switch__btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.mode;
        render();
        root.querySelector('#gate-password')?.focus();
      });
    });

    root.querySelector('#toggle-pw-vis')?.addEventListener('click', (e) => {
      const input = root.querySelector('#gate-password');
      if (!input) return;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      e.currentTarget.textContent = showing ? 'Show' : 'Hide';
    });

    root.querySelector('#btn-start-demo')?.addEventListener('click', async () => {
      setDemoMode(true);
      showSetupBox = false;
      await fetchMeta();
      render();
      showToast('Demo Mode enabled! Use password "seemantham" or admin "demo".', 'success');
      root.querySelector('#gate-password')?.focus();
    });

    root.querySelector('#btn-switch-demo')?.addEventListener('click', async () => {
      setDemoMode(true);
      showSetupBox = false;
      await fetchMeta();
      render();
      showToast('Switched to Demo Mode.', 'info');
    });

    root.querySelector('#btn-exit-demo')?.addEventListener('click', () => {
      setDemoMode(false);
      showSetupBox = !getApiUrl();
      render();
      showToast('Exited Demo Mode.', 'info');
    });

    root.querySelector('#btn-toggle-setup')?.addEventListener('click', () => {
      showSetupBox = true;
      render();
      root.querySelector('#setup-api-url')?.focus();
    });

    root.querySelector('#btn-setup-drawer')?.addEventListener('click', () => {
      showSetupBox = !showSetupBox;
      render();
    });

    root.querySelector('#btn-clear-slug')?.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.delete('event');
      window.history.replaceState({}, '', url.toString());
      eventMeta = null;
      render();
    });

    root.querySelector('#btn-save-api-url')?.addEventListener('click', async () => {
      const input = root.querySelector('#setup-api-url');
      const val = (input?.value || '').trim();
      if (!val || !/^https?:\/\//i.test(val)) {
        showToast('Please paste a valid https:// Apps Script Web App URL.', 'error');
        return;
      }
      const btn = root.querySelector('#btn-save-api-url');
      btn.disabled = true;
      btn.textContent = 'Testing...';
      setCustomApiUrl(val);
      try {
        await apiCall('ping');
        showSetupBox = false;
        await fetchMeta();
        render();
        showToast('Connected to Google Apps Script!', 'success');
      } catch (err) {
        btn.disabled = false;
        btn.textContent = 'Save & Test Connection';
        showToast(err.message || 'Connection failed', 'error', 5000);
      }
    });

    root.querySelector('#btn-clear-api-url')?.addEventListener('click', () => {
      setCustomApiUrl('');
      render();
      showToast('Cleared saved backend URL.', 'info');
    });

    root.querySelector('#gate-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pwInput = root.querySelector('#gate-password');
      const errEl = root.querySelector('#gate-error');
      const submitBtn = root.querySelector('#gate-submit');
      const password = (pwInput?.value || '').trim();

      if (!password) return;
      errEl.hidden = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Verifying...';

      try {
        if (mode === 'admin') {
          const res = await apiCall('loginAdmin', { password });
          saveSession({ role: 'admin', token: res.token });
          onAuthenticated();
        } else {
          const activeSlug = eventMeta ? eventMeta.id : '';
          const res = await apiCall('loginSelector', { password, slug: activeSlug });
          saveSession({
            role: 'selector',
            token: res.token,
            event: res.event
          });
          onAuthenticated();
        }
      } catch (err) {
        errEl.textContent = err.message || 'Invalid password.';
        errEl.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = mode === 'admin' ? 'Open Admin Dashboard' : 'Unlock Photo Gallery';
        pwInput?.select();
      }
    });
  };

  const fetchMeta = async () => {
    if (!slugParam || !isConfigured()) {
      eventMeta = null;
      return;
    }
    try {
      const res = await apiCall('eventMeta', { slug: slugParam });
      eventMeta = res.exists ? res.event : null;
    } catch (_) {
      eventMeta = null;
    }
  };

  render();
  if (slugParam && isConfigured()) {
    await fetchMeta();
    render();
  }
}

export function sunIcon() {
  return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path></svg>`;
}

export function moonIcon() {
  return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`;
}
