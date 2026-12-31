/**
 * Event Photo Picker — Google Apps Script Backend Bridge
 *
 * Deploy as a Web App:
 *   Execute as: Me (your Google account)
 *   Who has access: Anyone
 *
 * Guests NEVER need a Google sign-in — they authenticate with an Event Password.
 * Works with 100% private Google Drive folders.
 */

// ============================================================================
// INITIAL SETUP DEFAULTS (used only on first run to seed Script Properties)
// Change DEFAULT_ADMIN_PASSWORD before deploying (or update later in Admin UI)
// ============================================================================
const DEFAULT_ADMIN_PASSWORD = 'admin-change-me';

const INITIAL_EVENTS = [
  {
    id: 'seemantham',
    name: 'Seemantham',
    // Pre-configured with your Seemantham_All_Photos folder:
    sourceFolderId: '131tsFwxlhpeaWBKB-YTrUb2LXpv8Cr-s',
    // Leave empty to auto-create "Seemantham_Selected_Photos" next to Source on first setup,
    // or paste an existing Google Drive folder ID here:
    destFolderId: '',
    password: 'seemantham',
    active: true
  }
];

const CONFIG_KEY = 'EVENT_PHOTO_PICKER_CONFIG_V1';
const SECRET_KEY = 'EVENT_PHOTO_PICKER_SECRET_V1';
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_TREE_DEPTH = 10;
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';

// ============================================================================
// ONE-TIME AUTHORIZATION HELPER
// Run `authorizeDrive` once in the Apps Script editor (or deploy a new version)
// so Apps Script automatically requests full read/write Google Drive scope.
// ============================================================================
function authorizeDrive() {
  const root = DriveApp.getRootFolder();
  // Reference write methods inside an unreachable branch so Apps Script's static
  // scope detector grants full read/write `https://www.googleapis.com/auth/drive`
  if (false) {
    DriveApp.createFolder('_scope_check_');
    DriveApp.getFileById('_').makeCopy();
  }
  UrlFetchApp.fetch(DRIVE_API + '/about?fields=user', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });
  Logger.log('Authorized Google Drive for: ' + root.getName());
  return 'OK';
}

// ============================================================================
// WEB APP ENTRY POINTS
// ============================================================================

function doGet(e) {
  try {
    ensureInitialized_();
    return jsonResponse_({
      ok: true,
      service: 'event-photo-picker',
      status: 'ready',
      version: '1.0.0'
    });
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message || 'Server error' });
  }
}

function doPost(e) {
  try {
    ensureInitialized_();
    const raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    const action = String(body.action || '');

    switch (action) {
      // Public endpoints
      case 'ping':
        return jsonResponse_({ ok: true, status: 'ready', version: '1.0.0' });
      case 'eventMeta':
        return jsonResponse_(handleEventMeta_(body));
      case 'loginSelector':
        return jsonResponse_(handleLoginSelector_(body));
      case 'loginAdmin':
        return jsonResponse_(handleLoginAdmin_(body));

      // Selector (or Admin previewing an event) endpoints
      case 'listFolder':
        return jsonResponse_(handleListFolder_(body));
      case 'thumbnails':
        return jsonResponse_(handleThumbnails_(body));
      case 'preview':
        return jsonResponse_(handlePreview_(body));
      case 'copyFiles':
        return jsonResponse_(handleCopyFiles_(body));
      case 'removeFiles':
        return jsonResponse_(handleRemoveFiles_(body));

      // Admin / Uploader endpoints
      case 'adminListEvents':
        return jsonResponse_(handleAdminListEvents_(body));
      case 'adminSaveEvent':
        return jsonResponse_(handleAdminSaveEvent_(body));
      case 'adminDeleteEvent':
        return jsonResponse_(handleAdminDeleteEvent_(body));
      case 'adminValidateFolder':
        return jsonResponse_(handleAdminValidateFolder_(body));
      case 'adminChangePassword':
        return jsonResponse_(handleAdminChangePassword_(body));
      case 'adminListSubfolders':
        return jsonResponse_(handleAdminListSubfolders_(body));
      case 'adminCreateSubfolder':
        return jsonResponse_(handleAdminCreateSubfolder_(body));
      case 'adminUploadFile':
        return jsonResponse_(handleAdminUploadFile_(body));
      case 'adminEventToken':
        return jsonResponse_(handleAdminEventToken_(body));

      default:
        return jsonResponse_({ ok: false, error: 'Unknown action: ' + action });
    }
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : 'Unexpected server error',
      code: err && err.code ? err.code : 'ERROR'
    });
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ============================================================================
// CONFIGURATION & SECURITY HELPERS
// ============================================================================

function getProps_() {
  return PropertiesService.getScriptProperties();
}

function getSecret_() {
  const props = getProps_();
  let secret = props.getProperty(SECRET_KEY);
  if (!secret) {
    secret = Utilities.getUuid() + '-' + Utilities.getUuid();
    props.setProperty(SECRET_KEY, secret);
  }
  return secret;
}

function hashPassword_(password, salt) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(salt) + '::' + String(password),
    Utilities.Charset.UTF_8
  );
  return bytesToHex_(bytes);
}

function bytesToHex_(bytes) {
  return bytes.map(function (b) {
    const v = (b < 0 ? b + 256 : b).toString(16);
    return v.length === 1 ? '0' + v : v;
  }).join('');
}

function constantTimeEquals_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function ensureInitialized_() {
  const props = getProps_();
  if (props.getProperty(CONFIG_KEY)) {
    return;
  }
  const salt = Utilities.getUuid();
  getSecret_();

  const events = INITIAL_EVENTS.map(function (ev) {
    let destId = extractFolderId_(ev.destFolderId || '');
    const sourceId = extractFolderId_(ev.sourceFolderId || '');
    if (!destId && sourceId) {
      try {
        destId = findOrCreateSiblingFolder_(sourceId, ev.name + '_Selected_Photos');
      } catch (e) {
        destId = '';
      }
    }
    return {
      id: slugify_(ev.id || ev.name),
      name: String(ev.name || 'Event').trim(),
      sourceFolderId: sourceId,
      destFolderId: destId,
      passwordHash: hashPassword_(String(ev.password || ''), salt),
      active: ev.active !== false,
      createdAt: new Date().toISOString()
    };
  });

  const config = {
    salt: salt,
    adminPasswordHash: hashPassword_(DEFAULT_ADMIN_PASSWORD, salt),
    events: events
  };
  props.setProperty(CONFIG_KEY, JSON.stringify(config));
}

function getConfig_() {
  ensureInitialized_();
  const raw = getProps_().getProperty(CONFIG_KEY);
  return JSON.parse(raw);
}

function saveConfig_(config) {
  getProps_().setProperty(CONFIG_KEY, JSON.stringify(config));
}

function createToken_(payload) {
  const secret = getSecret_();
  const data = Object.assign({}, payload, {
    iat: Date.now(),
    exp: Date.now() + TOKEN_TTL_MS
  });
  const encoded = Utilities.base64EncodeWebSafe(JSON.stringify(data));
  const sigBytes = Utilities.computeHmacSha256Signature(encoded, secret);
  const sig = Utilities.base64EncodeWebSafe(sigBytes);
  return encoded + '.' + sig;
}

function verifyToken_(token) {
  if (!token || typeof token !== 'string') {
    throw authError_('Session expired. Please sign in again.');
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    throw authError_('Invalid session token.');
  }
  const secret = getSecret_();
  const expectedSig = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(parts[0], secret)
  );
  if (!constantTimeEquals_(parts[1], expectedSig)) {
    throw authError_('Invalid session signature.');
  }
  const payload = JSON.parse(
    Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8')
  );
  if (!payload.exp || Date.now() > payload.exp) {
    throw authError_('Session expired. Please enter your password again.');
  }
  return payload;
}

function requireAdmin_(body) {
  const payload = verifyToken_(body.token);
  if (payload.role !== 'admin') {
    throw authError_('Admin access required.');
  }
  return payload;
}

function requireEventAccess_(body) {
  const payload = verifyToken_(body.token);
  const config = getConfig_();
  const eventId = payload.role === 'admin' ? (body.eventId || payload.eventId) : payload.eventId;
  const event = config.events.find(function (ev) { return ev.id === eventId; });
  if (!event) {
    throw authError_('Event no longer exists.');
  }
  if (!event.active && payload.role !== 'admin') {
    throw authError_('This event is currently closed.');
  }
  return { payload: payload, event: event, config: config };
}

function authError_(msg) {
  const e = new Error(msg);
  e.code = 'AUTH_ERROR';
  return e;
}

function slugify_(str) {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || ('event-' + Date.now());
}

function extractFolderId_(input) {
  const str = String(input || '').trim();
  if (!str) return '';
  const folderMatch = str.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (folderMatch) return folderMatch[1];
  const idParamMatch = str.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (idParamMatch) return idParamMatch[1];
  if (/^[a-zA-Z0-9_-]{10,}$/.test(str)) return str;
  return '';
}

// ============================================================================
// AUTH HANDLERS
// ============================================================================

function handleEventMeta_(body) {
  const slug = slugify_(body.slug || '');
  if (!slug) {
    return { ok: true, exists: false };
  }
  const config = getConfig_();
  const ev = config.events.find(function (item) {
    return item.id === slug && item.active;
  });
  if (!ev) {
    return { ok: true, exists: false };
  }
  return {
    ok: true,
    exists: true,
    event: { id: ev.id, name: ev.name }
  };
}

function handleLoginSelector_(body) {
  const password = String(body.password || '').trim();
  const slug = body.slug ? slugify_(body.slug) : '';
  if (!password) {
    throw authError_('Please enter a password.');
  }
  const config = getConfig_();
  const hash = hashPassword_(password, config.salt);

  let matched = null;
  if (slug) {
    const candidate = config.events.find(function (ev) { return ev.id === slug; });
    if (candidate && candidate.active && constantTimeEquals_(candidate.passwordHash, hash)) {
      matched = candidate;
    }
  } else {
    matched = config.events.find(function (ev) {
      return ev.active && constantTimeEquals_(ev.passwordHash, hash);
    });
  }

  if (!matched) {
    throw authError_('Incorrect event password. Please check with the organizer.');
  }

  if (!matched.sourceFolderId) {
    throw new Error('This event does not have a source folder configured yet.');
  }

  // Ensure destination folder exists if it wasn't created during initial boot
  if (!matched.destFolderId) {
    matched.destFolderId = findOrCreateSiblingFolder_(
      matched.sourceFolderId,
      matched.name + '_Selected_Photos'
    );
    saveConfig_(config);
  }

  const token = createToken_({ role: 'selector', eventId: matched.id });
  return {
    ok: true,
    token: token,
    event: {
      id: matched.id,
      name: matched.name,
      sourceFolderId: matched.sourceFolderId,
      destFolderId: matched.destFolderId
    }
  };
}

function handleLoginAdmin_(body) {
  const password = String(body.password || '').trim();
  if (!password) {
    throw authError_('Please enter the admin password.');
  }
  const config = getConfig_();
  const hash = hashPassword_(password, config.salt);
  if (!constantTimeEquals_(config.adminPasswordHash, hash)) {
    throw authError_('Incorrect admin password.');
  }
  const token = createToken_({ role: 'admin' });
  return { ok: true, token: token };
}

function handleAdminEventToken_(body) {
  requireAdmin_(body);
  const config = getConfig_();
  const ev = config.events.find(function (item) { return item.id === body.eventId; });
  if (!ev) throw new Error('Event not found.');
  if (!ev.destFolderId && ev.sourceFolderId) {
    ev.destFolderId = findOrCreateSiblingFolder_(ev.sourceFolderId, ev.name + '_Selected_Photos');
    saveConfig_(config);
  }
  const token = createToken_({ role: 'selector', eventId: ev.id });
  return {
    ok: true,
    token: token,
    event: {
      id: ev.id,
      name: ev.name,
      sourceFolderId: ev.sourceFolderId,
      destFolderId: ev.destFolderId
    }
  };
}

// ============================================================================
// DRIVE API v3 HELPERS
// ============================================================================

function driveFetchJson_(url, options) {
  const token = ScriptApp.getOAuthToken();
  const opts = Object.assign({
    method: 'get',
    muteHttpExceptions: true
  }, options || {});
  opts.headers = Object.assign({
    Authorization: 'Bearer ' + token
  }, opts.headers || {});

  const resp = UrlFetchApp.fetch(url, opts);
  const code = resp.getResponseCode();
  const text = resp.getContentText();
  if (code < 200 || code >= 300) {
    let message = 'Google Drive API error (' + code + ')';
    try {
      const parsed = JSON.parse(text);
      if (parsed.error && parsed.error.message) {
        message = parsed.error.message;
      }
    } catch (_) {}
    throw new Error(message);
  }
  return text ? JSON.parse(text) : {};
}

function driveGetFileMeta_(fileId, fields) {
  const url = DRIVE_API + '/files/' + encodeURIComponent(fileId) +
    '?supportsAllDrives=true&fields=' + encodeURIComponent(fields || 'id,name,mimeType,parents,size');
  return driveFetchJson_(url);
}

function driveListChildren_(folderId, fields, extraQuery) {
  const items = [];
  let pageToken = '';
  const q = "'" + folderId.replace(/'/g, "\\'") + "' in parents and trashed = false" +
    (extraQuery ? ' and ' + extraQuery : '');
  const f = fields || 'nextPageToken,files(id,name,mimeType,size,modifiedTime,thumbnailLink,imageMediaMetadata(width,height,time),videoMediaMetadata(width,height,durationMillis),appProperties)';

  do {
    let url = DRIVE_API + '/files?pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true' +
      '&q=' + encodeURIComponent(q) +
      '&fields=' + encodeURIComponent(f);
    if (pageToken) {
      url += '&pageToken=' + encodeURIComponent(pageToken);
    }
    const data = driveFetchJson_(url);
    if (data.files && data.files.length) {
      Array.prototype.push.apply(items, data.files);
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return items;
}

function findOrCreateSiblingFolder_(sourceFolderId, folderName) {
  const srcMeta = driveGetFileMeta_(sourceFolderId, 'id,name,parents');
  const parentId = (srcMeta.parents && srcMeta.parents.length) ? srcMeta.parents[0] : 'root';

  // Check if sibling folder already exists
  const existing = driveListChildren_(
    parentId,
    'nextPageToken,files(id,name,mimeType)',
    "mimeType = 'application/vnd.google-apps.folder' and name = '" + folderName.replace(/'/g, "\\'") + "'"
  );
  if (existing.length > 0) {
    return existing[0].id;
  }

  const created = driveFetchJson_(DRIVE_API + '/files?supportsAllDrives=true&fields=id,name', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId]
    })
  });
  return created.id;
}

/**
 * Verifies that `targetId` is equal to `rootId` or a descendant of `rootId`,
 * returning breadcrumb path [{ id, name }, ...] from root down to target.
 */
function resolvePathUnderRoot_(targetId, rootId) {
  if (targetId === rootId) {
    const rootMeta = driveGetFileMeta_(rootId, 'id,name,mimeType');
    return [{ id: rootMeta.id, name: rootMeta.name }];
  }

  const chain = [];
  let currentId = targetId;
  let depth = 0;

  while (currentId && depth < MAX_TREE_DEPTH) {
    const meta = driveGetFileMeta_(currentId, 'id,name,mimeType,parents');
    chain.unshift({ id: meta.id, name: meta.name });
    if (meta.id === rootId) {
      return chain;
    }
    if (!meta.parents || !meta.parents.length) {
      break;
    }
    currentId = meta.parents[0];
    depth++;
  }

  throw authError_('Folder access denied: outside this event.');
}

function isParentInsideRoots_(parentIds, allowedRoots, cache) {
  if (!parentIds || !parentIds.length) return false;
  for (let i = 0; i < parentIds.length; i++) {
    let cur = parentIds[i];
    let depth = 0;
    while (cur && depth < MAX_TREE_DEPTH) {
      if (allowedRoots.indexOf(cur) !== -1) return true;
      if (cache[cur] === true) return true;
      if (cache[cur] === false) break;
      try {
        const meta = driveGetFileMeta_(cur, 'id,parents');
        if (!meta.parents || !meta.parents.length) {
          cache[cur] = false;
          break;
        }
        cur = meta.parents[0];
        depth++;
      } catch (_) {
        cache[cur] = false;
        break;
      }
    }
  }
  return false;
}

function isMediaFile_(file) {
  const mt = String(file.mimeType || '');
  return mt.indexOf('image/') === 0 || mt.indexOf('video/') === 0;
}

function buildDestIndex_(destFolderId) {
  const destItems = driveListChildren_(
    destFolderId,
    'nextPageToken,files(id,name,mimeType,size,appProperties)'
  );
  const bySourceId = {};
  const byNameSize = {};
  let mediaCount = 0;

  for (let i = 0; i < destItems.length; i++) {
    const f = destItems[i];
    if (!isMediaFile_(f)) continue;
    mediaCount++;
    if (f.appProperties && f.appProperties.sourceFileId) {
      bySourceId[f.appProperties.sourceFileId] = f.id;
    }
    const key = String(f.name || '').toLowerCase() + '|' + String(f.size || '');
    byNameSize[key] = f.id;
  }
  return { bySourceId: bySourceId, byNameSize: byNameSize, mediaCount: mediaCount };
}

function countMediaInFolder_(folderId) {
  const items = driveListChildren_(folderId, 'nextPageToken,files(id,mimeType)');
  let media = 0;
  let folders = 0;
  for (let i = 0; i < items.length; i++) {
    if (items[i].mimeType === 'application/vnd.google-apps.folder') {
      folders++;
    } else if (isMediaFile_(items[i])) {
      media++;
    }
  }
  return { media: media, folders: folders };
}

// ============================================================================
// SELECTOR HANDLERS
// ============================================================================

function thumbCacheKey_(eventId, fileId) {
  return 'th:' + eventId + ':' + fileId;
}

function cacheThumbLinks_(eventId, entries) {
  try {
    const cache = CacheService.getScriptCache();
    const keys = Object.keys(entries);
    for (let i = 0; i < keys.length; i += 200) {
      const slice = {};
      const end = Math.min(i + 200, keys.length);
      for (let j = i; j < end; j++) {
        slice[thumbCacheKey_(eventId, keys[j])] = entries[keys[j]];
      }
      cache.putAll(slice, 1800); // 30 minutes
    }
  } catch (_) {
    // Non-fatal: falls back to Drive metadata lookup on cache miss
  }
}

function getCachedThumbLinks_(eventId, fileIds) {
  const result = {};
  try {
    const cache = CacheService.getScriptCache();
    const keyToId = {};
    const keys = fileIds.map(function (id) {
      const k = thumbCacheKey_(eventId, id);
      keyToId[k] = id;
      return k;
    });
    const found = cache.getAll(keys);
    Object.keys(found).forEach(function (k) {
      if (found[k]) result[keyToId[k]] = found[k];
    });
  } catch (_) {}
  return result;
}

function handleListFolder_(body) {
  const ctx = requireEventAccess_(body);
  const event = ctx.event;
  const view = body.view === 'dest' ? 'dest' : 'source';
  const rootId = view === 'dest' ? event.destFolderId : event.sourceFolderId;
  const requestedFolderId = body.folderId || rootId;

  const breadcrumbs = resolvePathUnderRoot_(requestedFolderId, rootId);
  const children = driveListChildren_(requestedFolderId);
  const destIndex = buildDestIndex_(event.destFolderId);

  const folders = [];
  const files = [];
  const thumbEntries = {};

  for (let i = 0; i < children.length; i++) {
    const item = children[i];
    if (item.mimeType === 'application/vnd.google-apps.folder') {
      folders.push({
        id: item.id,
        name: item.name,
        modifiedTime: item.modifiedTime || ''
      });
    } else if (isMediaFile_(item)) {
      if (item.thumbnailLink) {
        thumbEntries[item.id] = item.thumbnailLink;
      }
      const nameSizeKey = String(item.name || '').toLowerCase() + '|' + String(item.size || '');
      const matchedDestId = view === 'dest'
        ? item.id
        : (destIndex.bySourceId[item.id] || destIndex.byNameSize[nameSizeKey] || null);

      files.push({
        id: item.id,
        name: item.name,
        mimeType: item.mimeType,
        size: Number(item.size || 0),
        modifiedTime: item.modifiedTime || '',
        width: item.imageMediaMetadata ? item.imageMediaMetadata.width
          : (item.videoMediaMetadata ? item.videoMediaMetadata.width : null),
        height: item.imageMediaMetadata ? item.imageMediaMetadata.height
          : (item.videoMediaMetadata ? item.videoMediaMetadata.height : null),
        takenTime: item.imageMediaMetadata && item.imageMediaMetadata.time
          ? item.imageMediaMetadata.time : null,
        durationMillis: item.videoMediaMetadata && item.videoMediaMetadata.durationMillis
          ? Number(item.videoMediaMetadata.durationMillis) : null,
        isSelected: Boolean(matchedDestId),
        destFileId: matchedDestId,
        sourceFileId: item.appProperties && item.appProperties.sourceFileId
          ? item.appProperties.sourceFileId : null
      });
    }
  }

  // Cache server-verified thumbnailLinks so subsequent thumbnail & preview calls skip Drive metadata round-trips
  cacheThumbLinks_(event.id, thumbEntries);

  let sourceCount = null;
  if (view === 'source' && requestedFolderId === event.sourceFolderId) {
    sourceCount = files.length;
  }

  return {
    ok: true,
    view: view,
    event: { id: event.id, name: event.name },
    folderId: requestedFolderId,
    rootId: rootId,
    breadcrumbs: breadcrumbs,
    folders: folders,
    files: files,
    counts: {
      sourceRootCount: sourceCount,
      destTotal: destIndex.mediaCount
    }
  };
}

function handleThumbnails_(body) {
  const ctx = requireEventAccess_(body);
  const event = ctx.event;
  const fileIds = Array.isArray(body.fileIds) ? body.fileIds.slice(0, 16) : [];
  const size = Math.min(Math.max(Number(body.size || 320), 160), 800);

  if (!fileIds.length) {
    return { ok: true, thumbnails: {} };
  }

  const token = ScriptApp.getOAuthToken();
  const cachedLinks = getCachedThumbLinks_(event.id, fileIds);
  const cacheMissIds = [];
  const imgQueue = [];
  const thumbnails = {};

  // Fast path: use cached server-verified thumbnailLinks directly (0 Drive API metadata round-trips)
  for (let i = 0; i < fileIds.length; i++) {
    const id = fileIds[i];
    if (cachedLinks[id]) {
      imgQueue.push({
        id: id,
        fromCache: true,
        request: {
          url: resizeGoogleThumbUrl_(cachedLinks[id], size),
          method: 'get',
          headers: { Authorization: 'Bearer ' + token },
          muteHttpExceptions: true
        }
      });
    } else {
      cacheMissIds.push(id);
    }
  }

  // Fallback path for any uncached IDs (e.g., cache expired after 30 min)
  if (cacheMissIds.length) {
    enqueueThumbMetadataFallback_(event, cacheMissIds, size, token, imgQueue, thumbnails);
  }

  // Fetch all thumbnail JPEGs in one parallel batch
  const staleIds = [];
  if (imgQueue.length) {
    const imgResponses = UrlFetchApp.fetchAll(imgQueue.map(function (q) { return q.request; }));
    for (let j = 0; j < imgResponses.length; j++) {
      const item = imgQueue[j];
      const resp = imgResponses[j];
      if (resp.getResponseCode() === 200) {
        const blob = resp.getBlob();
        const contentType = blob.getContentType() || 'image/jpeg';
        thumbnails[item.id] = 'data:' + contentType + ';base64,' +
          Utilities.base64Encode(blob.getBytes());
      } else if (item.fromCache) {
        staleIds.push(item.id);
      } else {
        thumbnails[item.id] = null;
      }
    }
  }

  // Self-heal if any cached signed thumbnailLink expired
  if (staleIds.length) {
    const retryQueue = [];
    enqueueThumbMetadataFallback_(event, staleIds, size, token, retryQueue, thumbnails);
    if (retryQueue.length) {
      const retryResps = UrlFetchApp.fetchAll(retryQueue.map(function (q) { return q.request; }));
      for (let k = 0; k < retryResps.length; k++) {
        const item = retryQueue[k];
        const resp = retryResps[k];
        if (resp.getResponseCode() === 200) {
          const blob = resp.getBlob();
          const contentType = blob.getContentType() || 'image/jpeg';
          thumbnails[item.id] = 'data:' + contentType + ';base64,' +
            Utilities.base64Encode(blob.getBytes());
        } else {
          thumbnails[item.id] = null;
        }
      }
    }
  }

  return { ok: true, thumbnails: thumbnails };
}

function enqueueThumbMetadataFallback_(event, ids, size, token, imgQueue, thumbnails) {
  const allowedRoots = [event.sourceFolderId, event.destFolderId];
  const parentCache = {};
  const freshCacheEntries = {};

  const metaRequests = ids.map(function (id) {
    return {
      url: DRIVE_API + '/files/' + encodeURIComponent(id) +
        '?supportsAllDrives=true&fields=id,parents,mimeType,size,thumbnailLink',
      method: 'get',
      headers: { Authorization: 'Bearer ' + token },
      muteHttpExceptions: true
    };
  });
  const metaResponses = UrlFetchApp.fetchAll(metaRequests);

  for (let i = 0; i < metaResponses.length; i++) {
    const id = ids[i];
    if (metaResponses[i].getResponseCode() !== 200) {
      thumbnails[id] = null;
      continue;
    }
    const meta = JSON.parse(metaResponses[i].getContentText());
    if (!isParentInsideRoots_(meta.parents, allowedRoots, parentCache)) {
      thumbnails[id] = null;
      continue;
    }

    if (meta.thumbnailLink) {
      freshCacheEntries[id] = meta.thumbnailLink;
      imgQueue.push({
        id: id,
        fromCache: false,
        request: {
          url: resizeGoogleThumbUrl_(meta.thumbnailLink, size),
          method: 'get',
          headers: { Authorization: 'Bearer ' + token },
          muteHttpExceptions: true
        }
      });
    } else if (meta.mimeType && meta.mimeType.indexOf('image/') === 0 && Number(meta.size || 0) <= 2500000) {
      imgQueue.push({
        id: id,
        fromCache: false,
        request: {
          url: DRIVE_API + '/files/' + encodeURIComponent(id) + '?alt=media&supportsAllDrives=true',
          method: 'get',
          headers: { Authorization: 'Bearer ' + token },
          muteHttpExceptions: true
        }
      });
    } else {
      thumbnails[id] = null;
    }
  }

  if (Object.keys(freshCacheEntries).length) {
    cacheThumbLinks_(event.id, freshCacheEntries);
  }
}

function handlePreview_(body) {
  const ctx = requireEventAccess_(body);
  const event = ctx.event;
  const fileId = String(body.fileId || '');
  const size = Math.min(Math.max(Number(body.size || 1600), 600), 2048);

  if (!fileId) throw new Error('Missing fileId');

  const token = ScriptApp.getOAuthToken();

  // Fast path: check cached thumbnailLink first to skip Drive API metadata lookup
  const cached = getCachedThumbLinks_(event.id, [fileId])[fileId];
  if (cached) {
    const fastResp = UrlFetchApp.fetch(resizeGoogleThumbUrl_(cached, size), {
      method: 'get',
      headers: { Authorization: 'Bearer ' + token },
      muteHttpExceptions: true
    });
    if (fastResp.getResponseCode() === 200) {
      const blob = fastResp.getBlob();
      const contentType = blob.getContentType() || 'image/jpeg';
      return {
        ok: true,
        dataUrl: 'data:' + contentType + ';base64,' + Utilities.base64Encode(blob.getBytes())
      };
    }
  }

  const meta = driveGetFileMeta_(
    fileId,
    'id,name,parents,mimeType,size,thumbnailLink,imageMediaMetadata(width,height)'
  );
  const allowedRoots = [event.sourceFolderId, event.destFolderId];
  if (!isParentInsideRoots_(meta.parents, allowedRoots, {})) {
    throw authError_('Access denied for this file.');
  }

  let url = '';
  if (meta.thumbnailLink) {
    const fresh = {};
    fresh[fileId] = meta.thumbnailLink;
    cacheThumbLinks_(event.id, fresh);
    url = resizeGoogleThumbUrl_(meta.thumbnailLink, size);
  } else if (meta.mimeType && meta.mimeType.indexOf('image/') === 0 && Number(meta.size || 0) <= 6000000) {
    url = DRIVE_API + '/files/' + encodeURIComponent(fileId) + '?alt=media&supportsAllDrives=true';
  } else {
    return { ok: true, dataUrl: null, name: meta.name, mimeType: meta.mimeType };
  }

  const resp = UrlFetchApp.fetch(url, {
    method: 'get',
    headers: { Authorization: 'Bearer ' + token },
    muteHttpExceptions: true
  });

  if (resp.getResponseCode() !== 200) {
    throw new Error('Could not load preview image.');
  }

  const blob = resp.getBlob();
  const contentType = blob.getContentType() || 'image/jpeg';
  return {
    ok: true,
    dataUrl: 'data:' + contentType + ';base64,' + Utilities.base64Encode(blob.getBytes()),
    name: meta.name,
    mimeType: meta.mimeType,
    width: meta.imageMediaMetadata ? meta.imageMediaMetadata.width : null,
    height: meta.imageMediaMetadata ? meta.imageMediaMetadata.height : null
  };
}

function resizeGoogleThumbUrl_(url, size) {
  if (/=s\d+/.test(url)) {
    return url.replace(/=s\d+/, '=s' + size);
  }
  return url + (url.indexOf('?') === -1 ? '?sz=w' : '&sz=w') + size;
}

function handleCopyFiles_(body) {
  const ctx = requireEventAccess_(body);
  const event = ctx.event;
  const fileIds = Array.isArray(body.fileIds) ? body.fileIds.slice(0, 20) : [];

  if (!fileIds.length) {
    return { ok: true, copied: [], skipped: [], failed: [] };
  }

  const destIndex = buildDestIndex_(event.destFolderId);
  const parentCache = {};
  const copied = [];
  const skipped = [];
  const failed = [];

  for (let i = 0; i < fileIds.length; i++) {
    const fileId = String(fileIds[i]);
    try {
      const meta = driveGetFileMeta_(fileId, 'id,name,size,mimeType,parents');
      if (!isParentInsideRoots_(meta.parents, [event.sourceFolderId], parentCache)) {
        failed.push({ id: fileId, error: 'File is not inside this event source folder.' });
        continue;
      }

      const nameSizeKey = String(meta.name || '').toLowerCase() + '|' + String(meta.size || '');
      const existingDestId = destIndex.bySourceId[fileId] || destIndex.byNameSize[nameSizeKey];
      if (existingDestId) {
        skipped.push({ sourceId: fileId, destId: existingDestId, name: meta.name });
        continue;
      }

      const result = driveFetchJson_(
        DRIVE_API + '/files/' + encodeURIComponent(fileId) + '/copy?supportsAllDrives=true&fields=id,name',
        {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify({
            name: meta.name,
            parents: [event.destFolderId],
            appProperties: {
              sourceFileId: fileId,
              eventId: event.id
            }
          })
        }
      );

      destIndex.bySourceId[fileId] = result.id;
      destIndex.byNameSize[nameSizeKey] = result.id;
      copied.push({ sourceId: fileId, destId: result.id, name: result.name });
    } catch (err) {
      failed.push({ id: fileId, error: err.message || 'Copy failed' });
    }
  }

  return {
    ok: true,
    copied: copied,
    skipped: skipped,
    failed: failed,
    destTotal: destIndex.mediaCount + copied.length
  };
}

function handleRemoveFiles_(body) {
  const ctx = requireEventAccess_(body);
  const event = ctx.event;
  const fileIds = Array.isArray(body.fileIds) ? body.fileIds.slice(0, 20) : [];

  if (!fileIds.length) {
    return { ok: true, removed: [], failed: [] };
  }

  const parentCache = {};
  const removed = [];
  const failed = [];

  for (let i = 0; i < fileIds.length; i++) {
    const fileId = String(fileIds[i]);
    try {
      const meta = driveGetFileMeta_(fileId, 'id,name,parents');
      // STRICT SAFETY: Only allow trashing copies inside destFolderId — NEVER sourceFolderId!
      if (!isParentInsideRoots_(meta.parents, [event.destFolderId], parentCache)) {
        failed.push({ id: fileId, error: 'Safety check: only copies in the Selected folder can be removed.' });
        continue;
      }

      driveFetchJson_(
        DRIVE_API + '/files/' + encodeURIComponent(fileId) + '?supportsAllDrives=true&fields=id,trashed',
        {
          method: 'patch',
          contentType: 'application/json',
          payload: JSON.stringify({ trashed: true })
        }
      );
      removed.push({ id: fileId, name: meta.name });
    } catch (err) {
      failed.push({ id: fileId, error: err.message || 'Remove failed' });
    }
  }

  const destIndex = buildDestIndex_(event.destFolderId);
  return {
    ok: true,
    removed: removed,
    failed: failed,
    destTotal: destIndex.mediaCount
  };
}

// ============================================================================
// ADMIN / UPLOADER HANDLERS
// ============================================================================

function handleAdminListEvents_(body) {
  requireAdmin_(body);
  const config = getConfig_();

  const events = config.events.map(function (ev) {
    let sourceName = '';
    let destName = '';
    let sourceCount = null;
    let destCount = null;
    let folderError = null;

    try {
      if (ev.sourceFolderId) {
        const sm = driveGetFileMeta_(ev.sourceFolderId, 'id,name');
        sourceName = sm.name;
        sourceCount = countMediaInFolder_(ev.sourceFolderId).media;
      }
      if (ev.destFolderId) {
        const dm = driveGetFileMeta_(ev.destFolderId, 'id,name');
        destName = dm.name;
        destCount = countMediaInFolder_(ev.destFolderId).media;
      }
    } catch (err) {
      folderError = err.message;
    }

    return {
      id: ev.id,
      name: ev.name,
      sourceFolderId: ev.sourceFolderId,
      sourceFolderName: sourceName,
      sourceCount: sourceCount,
      destFolderId: ev.destFolderId,
      destFolderName: destName,
      destCount: destCount,
      active: ev.active !== false,
      createdAt: ev.createdAt || '',
      folderError: folderError
    };
  });

  return { ok: true, events: events };
}

function handleAdminValidateFolder_(body) {
  requireAdmin_(body);
  const folderId = extractFolderId_(body.input || '');
  if (!folderId) {
    throw new Error('Could not find a valid Google Drive folder ID in that link.');
  }
  const meta = driveGetFileMeta_(folderId, 'id,name,mimeType');
  if (meta.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('That Drive link points to a file, not a folder.');
  }
  const counts = countMediaInFolder_(folderId);
  return {
    ok: true,
    folder: {
      id: meta.id,
      name: meta.name,
      mediaCount: counts.media,
      subfolderCount: counts.folders
    }
  };
}

function handleAdminSaveEvent_(body) {
  requireAdmin_(body);
  const config = getConfig_();

  const existingId = body.existingId ? String(body.existingId) : '';
  const name = String(body.name || '').trim();
  const slug = slugify_(body.slug || name);
  const sourceFolderId = extractFolderId_(body.sourceFolderInput || '');
  const autoCreateDest = Boolean(body.autoCreateDest);
  let destFolderId = extractFolderId_(body.destFolderInput || '');
  const password = String(body.password || '').trim();
  const active = body.active !== false;

  if (!name) throw new Error('Event name is required.');
  if (!sourceFolderId) throw new Error('A valid Source Google Drive folder link or ID is required.');

  // Verify source folder exists and is a folder
  const srcMeta = driveGetFileMeta_(sourceFolderId, 'id,name,mimeType');
  if (srcMeta.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('Source link is not a Google Drive folder.');
  }

  if (autoCreateDest && !destFolderId) {
    destFolderId = findOrCreateSiblingFolder_(sourceFolderId, name + '_Selected_Photos');
  }
  if (!destFolderId) {
    throw new Error('Please paste a Destination folder link/ID or enable auto-create.');
  }
  if (destFolderId === sourceFolderId) {
    throw new Error('Source and Destination folders must be different folders.');
  }

  const destMeta = driveGetFileMeta_(destFolderId, 'id,name,mimeType');
  if (destMeta.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('Destination link is not a Google Drive folder.');
  }

  const idx = existingId
    ? config.events.findIndex(function (ev) { return ev.id === existingId; })
    : -1;

  // Check duplicate slug
  const slugConflict = config.events.some(function (ev, i) {
    return ev.id === slug && i !== idx;
  });
  if (slugConflict) {
    throw new Error('Another event already uses the link slug "' + slug + '".');
  }

  let passwordHash = idx >= 0 ? config.events[idx].passwordHash : '';
  if (password) {
    passwordHash = hashPassword_(password, config.salt);
  } else if (idx < 0) {
    throw new Error('Please set a password for this new event.');
  }

  // Ensure active event passwords are unique (so password-only login works cleanly)
  if (active) {
    const pwConflict = config.events.some(function (ev, i) {
      return i !== idx && ev.active && constantTimeEquals_(ev.passwordHash, passwordHash);
    });
    if (pwConflict) {
      throw new Error('Another active event already uses this exact password. Please pick a unique password.');
    }
  }

  const record = {
    id: slug,
    name: name,
    sourceFolderId: sourceFolderId,
    destFolderId: destFolderId,
    passwordHash: passwordHash,
    active: active,
    createdAt: idx >= 0 ? config.events[idx].createdAt : new Date().toISOString()
  };

  if (idx >= 0) {
    config.events[idx] = record;
  } else {
    config.events.push(record);
  }

  saveConfig_(config);
  return {
    ok: true,
    event: {
      id: record.id,
      name: record.name,
      sourceFolderId: record.sourceFolderId,
      sourceFolderName: srcMeta.name,
      destFolderId: record.destFolderId,
      destFolderName: destMeta.name,
      active: record.active
    }
  };
}

function handleAdminDeleteEvent_(body) {
  requireAdmin_(body);
  const config = getConfig_();
  const id = String(body.eventId || '');
  const before = config.events.length;
  config.events = config.events.filter(function (ev) { return ev.id !== id; });
  if (config.events.length === before) {
    throw new Error('Event not found.');
  }
  saveConfig_(config);
  return { ok: true };
}

function handleAdminChangePassword_(body) {
  requireAdmin_(body);
  const currentPassword = String(body.currentPassword || '').trim();
  const newPassword = String(body.newPassword || '').trim();
  if (newPassword.length < 4) {
    throw new Error('New admin password must be at least 4 characters.');
  }
  const config = getConfig_();
  const currentHash = hashPassword_(currentPassword, config.salt);
  if (!constantTimeEquals_(config.adminPasswordHash, currentHash)) {
    throw authError_('Current admin password is incorrect.');
  }
  config.adminPasswordHash = hashPassword_(newPassword, config.salt);
  saveConfig_(config);
  return { ok: true };
}

function handleAdminListSubfolders_(body) {
  requireAdmin_(body);
  const config = getConfig_();
  const ev = config.events.find(function (item) { return item.id === body.eventId; });
  if (!ev) throw new Error('Event not found.');

  const targetId = body.folderId || ev.sourceFolderId;
  const breadcrumbs = resolvePathUnderRoot_(targetId, ev.sourceFolderId);
  const folders = driveListChildren_(
    targetId,
    'nextPageToken,files(id,name,modifiedTime)',
    "mimeType = 'application/vnd.google-apps.folder'"
  );
  return {
    ok: true,
    folderId: targetId,
    breadcrumbs: breadcrumbs,
    folders: folders
  };
}

function handleAdminCreateSubfolder_(body) {
  requireAdmin_(body);
  const config = getConfig_();
  const ev = config.events.find(function (item) { return item.id === body.eventId; });
  if (!ev) throw new Error('Event not found.');

  const parentId = body.parentFolderId || ev.sourceFolderId;
  resolvePathUnderRoot_(parentId, ev.sourceFolderId);
  const name = String(body.name || '').trim();
  if (!name) throw new Error('Folder name is required.');

  const created = driveFetchJson_(DRIVE_API + '/files?supportsAllDrives=true&fields=id,name', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({
      name: name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId]
    })
  });
  return { ok: true, folder: created };
}

function handleAdminUploadFile_(body) {
  requireAdmin_(body);
  const config = getConfig_();
  const ev = config.events.find(function (item) { return item.id === body.eventId; });
  if (!ev) throw new Error('Event not found.');

  const targetFolderId = body.folderId || ev.sourceFolderId;
  resolvePathUnderRoot_(targetFolderId, ev.sourceFolderId);

  const fileName = String(body.name || 'photo.jpg').trim();
  const mimeType = String(body.mimeType || 'image/jpeg').trim();
  const base64Data = String(body.base64Data || '');
  if (!base64Data) throw new Error('Empty file data.');

  const rawBytes = Utilities.base64Decode(base64Data);
  const boundary = '-------EventPhotoPickerBoundary' + Date.now();
  const metadata = JSON.stringify({
    name: fileName,
    parents: [targetFolderId]
  });

  const head = Utilities.newBlob(
    '--' + boundary + '\r\n' +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    metadata + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Type: ' + mimeType + '\r\n\r\n'
  ).getBytes();
  const tail = Utilities.newBlob('\r\n--' + boundary + '--').getBytes();
  const payload = head.concat(rawBytes, tail);

  const resp = UrlFetchApp.fetch(
    DRIVE_UPLOAD_API + '/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,size,mimeType',
    {
      method: 'post',
      contentType: 'multipart/related; boundary=' + boundary,
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      payload: payload,
      muteHttpExceptions: true
    }
  );

  const code = resp.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('Upload failed (' + code + '): ' + resp.getContentText());
  }

  return { ok: true, file: JSON.parse(resp.getContentText()) };
}
