/**
 * Interactive Demo Mode Backend (in-memory simulation of Google Drive + Apps Script)
 * Lets you explore Selector Mode, Lightbox, Dual-Folder Navigation, and Admin/Uploader
 * immediately before deploying Code.gs.
 */

const PALETTES = [
  ['#9a3412', '#ea580c', '#fed7aa', 'Ceremony Lamp'],
  ['#7c2d12', '#d97706', '#fef3c7', 'Marigold Garland'],
  ['#831843', '#db2777', '#fce7f3', 'Silk Saree'],
  ['#14532d', '#16a34a', '#dcfce7', 'Banana Leaf Decor'],
  ['#78350f', '#ca8a04', '#fef9c3', 'Bangles Blessing'],
  ['#1e3a8a', '#3b82f6', '#dbeafe', 'Family Portrait'],
  ['#581c87', '#9333ea', '#f3e8ff', 'Evening Lights'],
  ['#881337', '#e11d48', '#ffe4e6', 'Floral Rangoli'],
  ['#0f766e', '#14b8a6', '#ccfbf1', 'Candid Smile'],
  ['#713f12', '#eab308', '#fef08a', 'Traditional Brass']
];

function makeDemoSvgDataUrl(label, sublabel, paletteIdx, size = 400) {
  const [c1, c2, c3, motif] = PALETTES[paletteIdx % PALETTES.length];
  const w = size;
  const h = Math.round(size * 0.72);
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${c1}"/>
          <stop offset="55%" stop-color="${c2}"/>
          <stop offset="100%" stop-color="${c3}"/>
        </linearGradient>
      </defs>
      <rect width="100%" height="100%" fill="url(#g)"/>
      <circle cx="${w * 0.78}" cy="${h * 0.25}" r="${h * 0.34}" fill="rgba(255,255,255,0.14)"/>
      <circle cx="${w * 0.22}" cy="${h * 0.8}" r="${h * 0.42}" fill="rgba(0,0,0,0.12)"/>
      <rect x="${w * 0.08}" y="${h * 0.14}" width="${w * 0.84}" height="${h * 0.72}" rx="${Math.round(w * 0.03)}"
            fill="rgba(0,0,0,0.18)" stroke="rgba(255,255,255,0.28)" stroke-width="1.5"/>
      <text x="50%" y="44%" text-anchor="middle" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif"
            font-size="${Math.round(w * 0.06)}" font-weight="700">${label}</text>
      <text x="50%" y="58%" text-anchor="middle" fill="rgba(255,255,255,0.9)" font-family="system-ui,-apple-system,sans-serif"
            font-size="${Math.round(w * 0.038)}">${motif}</text>
      <text x="50%" y="72%" text-anchor="middle" fill="rgba(255,255,255,0.72)" font-family="system-ui,-apple-system,sans-serif"
            font-size="${Math.round(w * 0.032)}">${sublabel}</text>
    </svg>
  `.trim();
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

let demoDb = null;

function initDemoDb() {
  if (demoDb) return demoDb;

  const sourceFiles = [];
  for (let i = 1; i <= 24; i++) {
    const num = 1419 + i;
    sourceFiles.push({
      id: 'demo-src-' + i,
      parentId: i > 18 ? 'demo-sub-candid' : '131tsFwxlhpeaWBKB-YTrUb2LXpv8Cr-s',
      name: `BVV_${num}.JPG`,
      mimeType: 'image/jpeg',
      size: 14200000 + (i * 193000) % 3500000,
      modifiedTime: new Date(Date.UTC(2026, 11, 26, 11, i, 0)).toISOString(),
      width: 6000,
      height: 4000,
      paletteIdx: i - 1
    });
  }

  // Pre-seed 3 already-selected photos in Destination
  const destFiles = [1, 4, 9].map((idx) => {
    const src = sourceFiles[idx - 1];
    return {
      id: 'demo-dest-' + idx,
      parentId: 'demo-seemantham-selected',
      name: src.name,
      mimeType: src.mimeType,
      size: src.size,
      modifiedTime: new Date().toISOString(),
      width: src.width,
      height: src.height,
      paletteIdx: src.paletteIdx,
      sourceFileId: src.id
    };
  });

  demoDb = {
    adminPassword: 'demo',
    folders: {
      '131tsFwxlhpeaWBKB-YTrUb2LXpv8Cr-s': {
        id: '131tsFwxlhpeaWBKB-YTrUb2LXpv8Cr-s',
        name: 'Seemantham_All_Photos',
        parentId: null
      },
      'demo-sub-candid': {
        id: 'demo-sub-candid',
        name: 'Candid_Moments',
        parentId: '131tsFwxlhpeaWBKB-YTrUb2LXpv8Cr-s'
      },
      'demo-seemantham-selected': {
        id: 'demo-seemantham-selected',
        name: 'Seemantham_Selected_Photos',
        parentId: null
      }
    },
    events: [
      {
        id: 'seemantham',
        name: 'Seemantham',
        sourceFolderId: '131tsFwxlhpeaWBKB-YTrUb2LXpv8Cr-s',
        destFolderId: 'demo-seemantham-selected',
        password: 'seemantham',
        active: true,
        createdAt: new Date().toISOString()
      }
    ],
    files: sourceFiles.concat(destFiles),
    uploadedDataUrls: {}
  };

  return demoDb;
}

function delay(ms = 140) {
  return new Promise((r) => setTimeout(r, ms));
}

function buildBreadcrumbs(db, folderId, rootId) {
  const chain = [];
  let cur = folderId;
  let guard = 0;
  while (cur && guard < 10) {
    const f = db.folders[cur];
    if (!f) break;
    chain.unshift({ id: f.id, name: f.name });
    if (f.id === rootId) break;
    cur = f.parentId;
    guard++;
  }
  return chain;
}

export async function handleDemoRequest(action, payload = {}) {
  const db = initDemoDb();
  await delay(120);

  switch (action) {
    case 'ping':
      return { ok: true, status: 'demo', version: '1.0.0-demo' };

    case 'eventMeta': {
      const ev = db.events.find((e) => e.id === payload.slug && e.active);
      return ev ? { ok: true, exists: true, event: { id: ev.id, name: ev.name } } : { ok: true, exists: false };
    }

    case 'loginSelector': {
      const pw = String(payload.password || '').trim();
      const ev = db.events.find((e) =>
        e.active && e.password === pw && (!payload.slug || e.id === payload.slug)
      );
      if (!ev) throw new Error('Demo hint: use password "seemantham"');
      return {
        ok: true,
        token: 'demo-selector:' + ev.id,
        event: {
          id: ev.id,
          name: ev.name,
          sourceFolderId: ev.sourceFolderId,
          destFolderId: ev.destFolderId
        }
      };
    }

    case 'loginAdmin': {
      const pw = String(payload.password || '').trim();
      if (pw !== db.adminPassword) {
        throw new Error('Demo hint: admin password is "demo"');
      }
      return { ok: true, token: 'demo-admin' };
    }

    case 'adminEventToken': {
      const ev = db.events.find((e) => e.id === payload.eventId);
      if (!ev) throw new Error('Event not found');
      return {
        ok: true,
        token: 'demo-selector:' + ev.id,
        event: {
          id: ev.id,
          name: ev.name,
          sourceFolderId: ev.sourceFolderId,
          destFolderId: ev.destFolderId
        }
      };
    }

    case 'listFolder': {
      const evId = String(payload.token || '').split(':')[1] || db.events[0].id;
      const ev = db.events.find((e) => e.id === evId) || db.events[0];
      const view = payload.view === 'dest' ? 'dest' : 'source';
      const rootId = view === 'dest' ? ev.destFolderId : ev.sourceFolderId;
      const folderId = payload.folderId || rootId;

      const destFiles = db.files.filter((f) => f.parentId === ev.destFolderId);
      const destBySource = {};
      destFiles.forEach((f) => {
        if (f.sourceFileId) destBySource[f.sourceFileId] = f.id;
      });

      const subfolders = Object.values(db.folders).filter((f) => f.parentId === folderId);
      const files = db.files
        .filter((f) => f.parentId === folderId)
        .map((f) => ({
          ...f,
          isSelected: view === 'dest' ? true : Boolean(destBySource[f.id]),
          destFileId: view === 'dest' ? f.id : (destBySource[f.id] || null)
        }));

      const rootSrcFiles = db.files.filter((f) => f.parentId === ev.sourceFolderId).length;
      return {
        ok: true,
        view,
        event: { id: ev.id, name: ev.name },
        folderId,
        rootId,
        breadcrumbs: buildBreadcrumbs(db, folderId, rootId),
        folders: subfolders,
        files,
        counts: {
          sourceRootCount: view === 'source' && folderId === ev.sourceFolderId ? rootSrcFiles : null,
          destTotal: destFiles.length
        }
      };
    }

    case 'thumbnails': {
      const thumbs = {};
      (payload.fileIds || []).forEach((id) => {
        if (db.uploadedDataUrls[id]) {
          thumbs[id] = db.uploadedDataUrls[id];
          return;
        }
        const f = db.files.find((item) => item.id === id);
        if (f) {
          thumbs[id] = makeDemoSvgDataUrl(f.name, 'Demo Preview', f.paletteIdx || 0, 420);
        }
      });
      return { ok: true, thumbnails: thumbs };
    }

    case 'preview': {
      const id = payload.fileId;
      if (db.uploadedDataUrls[id]) {
        return { ok: true, dataUrl: db.uploadedDataUrls[id], name: 'Uploaded photo' };
      }
      const f = db.files.find((item) => item.id === id);
      if (!f) throw new Error('Photo not found');
      return {
        ok: true,
        dataUrl: makeDemoSvgDataUrl(f.name, 'Full HD Lightbox Preview (Demo)', f.paletteIdx || 0, 1200),
        name: f.name,
        mimeType: f.mimeType,
        width: f.width,
        height: f.height
      };
    }

    case 'copyFiles': {
      const evId = String(payload.token || '').split(':')[1] || db.events[0].id;
      const ev = db.events.find((e) => e.id === evId) || db.events[0];
      const copied = [];
      const skipped = [];

      (payload.fileIds || []).forEach((srcId) => {
        const src = db.files.find((f) => f.id === srcId);
        if (!src) return;
        const already = db.files.find((f) => f.parentId === ev.destFolderId && f.sourceFileId === srcId);
        if (already) {
          skipped.push({ sourceId: srcId, destId: already.id, name: src.name });
          return;
        }
        const newId = 'demo-copy-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
        db.files.push({
          ...src,
          id: newId,
          parentId: ev.destFolderId,
          sourceFileId: srcId,
          modifiedTime: new Date().toISOString()
        });
        if (db.uploadedDataUrls[srcId]) {
          db.uploadedDataUrls[newId] = db.uploadedDataUrls[srcId];
        }
        copied.push({ sourceId: srcId, destId: newId, name: src.name });
      });

      const destTotal = db.files.filter((f) => f.parentId === ev.destFolderId).length;
      return { ok: true, copied, skipped, failed: [], destTotal };
    }

    case 'removeFiles': {
      const evId = String(payload.token || '').split(':')[1] || db.events[0].id;
      const ev = db.events.find((e) => e.id === evId) || db.events[0];
      const removed = [];
      const idSet = new Set(payload.fileIds || []);
      db.files = db.files.filter((f) => {
        if (f.parentId === ev.destFolderId && idSet.has(f.id)) {
          removed.push({ id: f.id, name: f.name });
          return false;
        }
        return true;
      });
      const destTotal = db.files.filter((f) => f.parentId === ev.destFolderId).length;
      return { ok: true, removed, failed: [], destTotal };
    }

    case 'adminListEvents': {
      const events = db.events.map((ev) => ({
        ...ev,
        sourceFolderName: db.folders[ev.sourceFolderId]?.name || ev.sourceFolderId,
        destFolderName: db.folders[ev.destFolderId]?.name || ev.destFolderId,
        sourceCount: db.files.filter((f) => f.parentId === ev.sourceFolderId).length,
        destCount: db.files.filter((f) => f.parentId === ev.destFolderId).length
      }));
      return { ok: true, events };
    }

    case 'adminValidateFolder': {
      const id = String(payload.input || '').trim().replace(/.*\/folders\//, '').split(/[?/#]/)[0];
      if (!id) throw new Error('Enter a folder link or ID');
      const folder = db.folders[id] || { id, name: 'Drive_Folder_' + id.slice(0, 6) };
      return {
        ok: true,
        folder: {
          id: folder.id,
          name: folder.name,
          mediaCount: db.files.filter((f) => f.parentId === folder.id).length,
          subfolderCount: Object.values(db.folders).filter((f) => f.parentId === folder.id).length
        }
      };
    }

    case 'adminSaveEvent': {
      const slug = (payload.slug || payload.name || 'event').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const srcId = String(payload.sourceFolderInput || '').trim().replace(/.*\/folders\//, '').split(/[?/#]/)[0] || ('demo-src-' + slug);
      const destId = payload.autoCreateDest && !payload.destFolderInput
        ? ('demo-dest-' + slug)
        : (String(payload.destFolderInput || '').trim().replace(/.*\/folders\//, '').split(/[?/#]/)[0] || ('demo-dest-' + slug));

      if (!db.folders[srcId]) db.folders[srcId] = { id: srcId, name: payload.name + '_All_Photos', parentId: null };
      if (!db.folders[destId]) db.folders[destId] = { id: destId, name: payload.name + '_Selected_Photos', parentId: null };

      const idx = payload.existingId ? db.events.findIndex((e) => e.id === payload.existingId) : -1;
      const existing = idx >= 0 ? db.events[idx] : null;
      const rec = {
        id: slug,
        name: payload.name,
        sourceFolderId: srcId,
        destFolderId: destId,
        password: payload.password || existing?.password || 'event123',
        active: payload.active !== false,
        createdAt: existing?.createdAt || new Date().toISOString()
      };
      if (idx >= 0) db.events[idx] = rec;
      else db.events.push(rec);
      return { ok: true, event: rec };
    }

    case 'adminDeleteEvent': {
      db.events = db.events.filter((e) => e.id !== payload.eventId);
      return { ok: true };
    }

    case 'adminChangePassword': {
      if (payload.currentPassword !== db.adminPassword) throw new Error('Current password is incorrect');
      db.adminPassword = payload.newPassword;
      return { ok: true };
    }

    case 'adminListSubfolders': {
      const ev = db.events.find((e) => e.id === payload.eventId);
      if (!ev) throw new Error('Event not found');
      const targetId = payload.folderId || ev.sourceFolderId;
      return {
        ok: true,
        folderId: targetId,
        breadcrumbs: buildBreadcrumbs(db, targetId, ev.sourceFolderId),
        folders: Object.values(db.folders).filter((f) => f.parentId === targetId)
      };
    }

    case 'adminCreateSubfolder': {
      const id = 'demo-sub-' + Date.now();
      const folder = { id, name: payload.name, parentId: payload.parentFolderId };
      db.folders[id] = folder;
      return { ok: true, folder };
    }

    case 'adminUploadFile': {
      const ev = db.events.find((e) => e.id === payload.eventId);
      if (!ev) throw new Error('Event not found');
      const id = 'demo-up-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5);
      const file = {
        id,
        parentId: payload.folderId || ev.sourceFolderId,
        name: payload.name,
        mimeType: payload.mimeType || 'image/jpeg',
        size: Math.round((payload.base64Data || '').length * 0.75),
        modifiedTime: new Date().toISOString(),
        paletteIdx: db.files.length
      };
      if (payload.base64Data && (payload.mimeType || '').startsWith('image/')) {
        db.uploadedDataUrls[id] = `data:${payload.mimeType};base64,${payload.base64Data}`;
      }
      db.files.unshift(file);
      return { ok: true, file };
    }

    default:
      throw new Error('Unsupported demo action: ' + action);
  }
}
