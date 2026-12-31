/**
 * Event Photo Picker — Application Entrypoint
 */
import { applyTheme, state } from './state.js';
import { renderGateView } from './views/gate.js';
import { destroyGalleryView, renderGalleryView } from './views/gallery.js';
import { renderAdminView } from './views/admin.js';

const appRoot = document.getElementById('app');

function renderCurrentRoute() {
  destroyGalleryView();

  if (!state.session || !state.session.token) {
    renderGateView(appRoot, {
      onAuthenticated: renderCurrentRoute
    });
    return;
  }

  if (state.session.role === 'admin') {
    renderAdminView(appRoot, {
      onLogout: renderCurrentRoute,
      onOpenEventAsSelector: renderCurrentRoute
    });
    return;
  }

  renderGalleryView(appRoot, {
    onLogout: renderCurrentRoute,
    onReturnAdmin: renderCurrentRoute
  });
}

applyTheme(state.theme);
renderCurrentRoute();
