/**
 * Event Photo Picker — Frontend Configuration
 *
 * After deploying apps-script/Code.gs as a Google Apps Script Web App,
 * paste your Web App URL ("https://script.google.com/macros/s/.../exec") below
 * and commit to GitHub.
 */
export const APP_CONFIG = {
  appName: 'Event Photo Picker',
  // Deployed Google Apps Script Web App URL:
  apiUrl: 'https://script.google.com/macros/s/AKfycbyaOmrEHuTVDjXPYeYRWDiiwVxvuwdJHgrq7eVpDKvKuWCq_4pWwozBDYJQfaLeYWtwtQ/exec',
  // Optional: default event slug when none is provided in ?event=...
  defaultEventSlug: '',
  // Number of thumbnails requested per Apps Script batch (smaller = faster first paint)
  thumbBatchSize: 8,
  // Grid thumbnail resolution in pixels (crisp on mobile & desktop, fast over cellular)
  thumbSize: 320,
  // Progressive chunk size for smooth scrolling on large galleries (800+ photos)
  renderChunkSize: 60,
  // Batch size for copy/remove requests to Apps Script
  transferBatchSize: 5,
  // Auto-sync triggers when queued changes hit this volume OR after idle ms
  syncBatchThreshold: 5,
  syncIdleMs: 4000
};
