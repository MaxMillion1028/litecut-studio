/**
 * Local Project & Binary Media Vault Auto-Backup Manager (v3).
 *
 * Solves "待重新連結本機素材" completely by persisting the actual imported File / Blob objects
 * (and FileSystemFileHandles when available) directly inside an IndexedDB Binary Media Vault
 * (`media_vault`) alongside automatic 15-minute local `.litecut.json` backups and debounced live saves!
 */

export const AUTO_BACKUP_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
const IDB_NAME = 'litecut_autobackup_db';
const IDB_VERSION = 2;
const IDB_STORE_BACKUPS = 'backups';
const IDB_STORE_MEDIA = 'media_vault';

function makeMediaFingerprint(name, sizeBytes, type) {
  return `${name || ''}::${sizeBytes || 0}::${type || ''}`;
}

function openBackupIDB() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE_BACKUPS)) {
          db.createObjectStore(IDB_STORE_BACKUPS);
        }
        if (!db.objectStoreNames.contains(IDB_STORE_MEDIA)) {
          const mediaStore = db.createObjectStore(IDB_STORE_MEDIA, { keyPath: 'id' });
          mediaStore.createIndex('by_fingerprint', 'fingerprint', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeSnapshotToIDB(key, payload) {
  const db = await openBackupIDB();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_BACKUPS, 'readwrite');
      tx.objectStore(IDB_STORE_BACKUPS).put(payload, key);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function readLatestSnapshotFromIDB() {
  const db = await openBackupIDB();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_BACKUPS, 'readonly');
      const req = tx.objectStore(IDB_STORE_BACKUPS).get('latest_project');
      req.onsuccess = () => {
        db.close();
        resolve(req.result || null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

/**
 * Stores a media item's raw File/Blob (and optional FileSystemFileHandle) in IndexedDB
 * so auto-saved projects reconnect all videos, audio, and images automatically with zero prompts!
 */
export async function saveMediaItemToVault(mediaItem) {
  if (!mediaItem?.id || !mediaItem?.file) return false;
  const db = await openBackupIDB();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_MEDIA, 'readwrite');
      tx.objectStore(IDB_STORE_MEDIA).put({
        id: mediaItem.id,
        fingerprint: makeMediaFingerprint(mediaItem.name, mediaItem.sizeBytes, mediaItem.type),
        name: mediaItem.name,
        type: mediaItem.type,
        sizeBytes: mediaItem.sizeBytes || mediaItem.file.size || 0,
        fileBlob: mediaItem.file,
        fileHandle: mediaItem.fileHandle || null,
        savedAt: Date.now(),
      });
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

async function lookupMediaRecordInVault(descriptor) {
  const db = await openBackupIDB();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_MEDIA, 'readonly');
      const store = tx.objectStore(IDB_STORE_MEDIA);
      const byIdReq = store.get(descriptor.id);

      byIdReq.onsuccess = () => {
        if (byIdReq.result?.fileBlob || byIdReq.result?.fileHandle) {
          db.close();
          resolve(byIdReq.result);
          return;
        }
        // Fallback: lookup by name + sizeBytes + type fingerprint (e.g. when loading an older .json backup!)
        const fp = makeMediaFingerprint(descriptor.name, descriptor.sizeBytes, descriptor.type);
        if (store.indexNames.contains('by_fingerprint')) {
          const idxReq = store.index('by_fingerprint').get(fp);
          idxReq.onsuccess = () => {
            db.close();
            resolve(idxReq.result || null);
          };
          idxReq.onerror = () => {
            db.close();
            resolve(null);
          };
        } else {
          db.close();
          resolve(null);
        }
      };
      byIdReq.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

function blobToBase64DataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

async function dataUrlToFile(dataUrl, filename, mimeType) {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  return new File([blob], filename, { type: mimeType || blob.type });
}

/**
 * Rehydrates all media items for a restored backup payload using:
 * 1) IndexedDB Binary Media Vault (works for multi-hundred-MB local video files!)
 * 2) Embedded dataUrl inside .litecut.json (for compact files <= 12 MB so portable JSON backups are 100% self-contained!)
 */
export async function rehydrateBackupMediaItems(payload, loadLocalMediaFileFn) {
  const descriptors = Array.isArray(payload?.mediaDescriptors) ? payload.mediaDescriptors : [];
  const restoredItems = [];

  for (const desc of descriptors) {
    let fileObj = null;
    let handleObj = null;

    // 1. Check IndexedDB binary vault first (zero decode cost, handles large videos)
    const vaultRec = await lookupMediaRecordInVault(desc);
    if (vaultRec) {
      handleObj = vaultRec.fileHandle || null;
      if (vaultRec.fileBlob instanceof Blob) {
        fileObj =
          vaultRec.fileBlob instanceof File
            ? vaultRec.fileBlob
            : new File([vaultRec.fileBlob], desc.name, {
                type: vaultRec.fileBlob.type || 'application/octet-stream',
              });
      } else if (handleObj && typeof handleObj.getFile === 'function') {
        try {
          fileObj = await handleObj.getFile();
        } catch {
          fileObj = null;
        }
      }
    }

    // 2. Check embedded portable dataUrl inside .litecut.json backup file
    if (!fileObj && desc.embeddedDataUrl) {
      try {
        fileObj = await dataUrlToFile(desc.embeddedDataUrl, desc.name, desc.mimeType);
      } catch {
        fileObj = null;
      }
    }

    if (fileObj) {
      try {
        const loaded = await loadLocalMediaFileFn(fileObj);
        const linkedItem = {
          ...loaded,
          id: desc.id, // Preserve exact timeline mediaId so all V1/A1 clips link instantaneously!
          fileHandle: handleObj,
        };
        restoredItems.push(linkedItem);
        // Ensure vault also indexes under this exact desc.id
        await saveMediaItemToVault(linkedItem);
      } catch {
        // If browser cannot decode file, skip cleanly
      }
    }
  }

  return restoredItems;
}

function formatHHMM(date = new Date()) {
  return [date.getHours(), date.getMinutes()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

/**
 * Serializes project backup.
 * When embedCompactMedia = true (for local .litecut.json file export), embeds files <= 15 MB
 * directly inside the JSON file while larger video files are linked seamlessly via IndexedDB Media Vault!
 */
export async function serializeProjectBackupAsync(state, { embedCompactMedia = false } = {}) {
  const MAX_EMBED_BYTES = 15 * 1024 * 1024; // 15 MB per file portable embed threshold
  const mediaDescriptors = [];

  for (const m of state.mediaPool) {
    // Always ensure every active media file is stored in IndexedDB Media Vault!
    await saveMediaItemToVault(m);

    let embeddedDataUrl = undefined;
    if (embedCompactMedia && m.file && (m.sizeBytes || m.file.size || 0) <= MAX_EMBED_BYTES) {
      embeddedDataUrl = (await blobToBase64DataUrl(m.file)) || undefined;
    }

    mediaDescriptors.push({
      id: m.id,
      name: m.name,
      type: m.type,
      mimeType: m.file?.type || '',
      duration: m.duration,
      width: m.width || 0,
      height: m.height || 0,
      sizeBytes: m.sizeBytes || m.file?.size || 0,
      hasAudio: m.hasAudio !== false,
      ...(embeddedDataUrl ? { embeddedDataUrl } : {}),
    });
  }

  return {
    app: 'LiteCut Studio',
    schemaVersion: 3,
    savedAt: new Date().toISOString(),
    timeline: state.timeline,
    mediaDescriptors,
  };
}

export function createBackupManager(store) {
  let fileHandle = null;
  let boundFileName = '';
  let mode = 'unbound'; // 'file-handle' | 'browser-download' | 'unbound'
  let intervalTimer = null;
  let liveVaultDebounce = null;
  let lastBackupAt = null;
  let isSaving = false;

  const supportsFileSystemAccess =
    typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';

  function triggerJsonDownload(jsonString, filename) {
    const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function start15MinSchedule() {
    if (intervalTimer) clearInterval(intervalTimer);
    intervalTimer = setInterval(() => {
      performBackup('auto-15m').catch(() => {});
    }, AUTO_BACKUP_INTERVAL_MS);
  }

  function syncBackupStatusToUI(extraPatch = {}) {
    const timeLabel = lastBackupAt ? formatHHMM(lastBackupAt) : '--:--';
    store.updateUI({
      backupBound: mode !== 'unbound',
      backupMode: mode,
      backupFileName: boundFileName,
      lastBackupTimeLabel: timeLabel,
      ...extraPatch,
    });
  }

  // Automatically keep IndexedDB snapshot + binary media vault up to date 1.2s after any edit or media import!
  store.subscribe((state, reason) => {
    if (!state.ui.projectInitialized) return;
    if (reason === 'timeline' || reason === 'media') {
      if (liveVaultDebounce) clearTimeout(liveVaultDebounce);
      liveVaultDebounce = setTimeout(async () => {
        try {
          const snap = await serializeProjectBackupAsync(store.getState(), {
            embedCompactMedia: false,
          });
          await writeSnapshotToIDB('latest_project', snap);
        } catch {
          // ignore background IDB write issue
        }
      }, 1000);
    }
  });

  async function bindNewBackupFileHandle(projectName) {
    const safeName = (projectName || 'YouTube_剪接專案')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .trim();
    const suggestedName = `${safeName}_自動備份.litecut.json`;

    if (!supportsFileSystemAccess) {
      return await bindDownloadFallbackMode(projectName);
    }

    const handle = await window.showSaveFilePicker({
      suggestedName,
      types: [
        {
          description: 'LiteCut 剪接專案備份檔 (.litecut.json)',
          accept: { 'application/json': ['.json'] },
        },
      ],
    });

    fileHandle = handle;
    boundFileName = handle.name || suggestedName;
    mode = 'file-handle';
    start15MinSchedule();
    await performBackup('initial');
    return { mode, fileName: boundFileName };
  }

  async function bindDownloadFallbackMode(projectName, { skipInitialDownload = false } = {}) {
    const safeName = (projectName || 'YouTube_剪接專案')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .trim();
    fileHandle = null;
    boundFileName = `${safeName}_自動備份.litecut.json`;
    mode = 'browser-download';
    start15MinSchedule();
    await performBackup(skipInitialDownload ? 'idb-only' : 'initial');
    return { mode, fileName: boundFileName };
  }

  function attachExistingFileHandle(handle, fallbackName = '專案備份.litecut.json') {
    if (handle && typeof handle.createWritable === 'function') {
      fileHandle = handle;
      boundFileName = handle.name || fallbackName;
      mode = 'file-handle';
    } else {
      fileHandle = null;
      boundFileName = fallbackName;
      mode = 'browser-download';
    }
    lastBackupAt = new Date();
    start15MinSchedule();
    syncBackupStatusToUI();
  }

  async function performBackup(trigger = 'manual') {
    if (isSaving) return false;
    isSaving = true;

    try {
      const state = store.getState();
      // Always save lean snapshot + full File blobs to IndexedDB Media Vault
      const idbSnapshot = await serializeProjectBackupAsync(state, { embedCompactMedia: false });
      await writeSnapshotToIDB('latest_project', idbSnapshot);

      if (trigger !== 'idb-only') {
        // For local disk .litecut.json file, also embed compact assets (<=15MB) directly so even moving the JSON is self-contained!
        const diskSnapshot = await serializeProjectBackupAsync(state, { embedCompactMedia: true });
        const jsonText = JSON.stringify(diskSnapshot, null, 2);

        if (mode === 'file-handle' && fileHandle) {
          if (typeof fileHandle.queryPermission === 'function') {
            const perm = await fileHandle.queryPermission({ mode: 'readwrite' });
            if (perm !== 'granted' && trigger === 'manual' && fileHandle.requestPermission) {
              await fileHandle.requestPermission({ mode: 'readwrite' });
            }
          }
          const writable = await fileHandle.createWritable();
          await writable.write(jsonText);
          await writable.close();
        } else if (mode === 'browser-download') {
          triggerJsonDownload(jsonText, boundFileName || '專案自動備份.litecut.json');
        }
      }

      lastBackupAt = new Date();
      const hhmm = formatHHMM(lastBackupAt);
      const statusMsg =
        trigger === 'auto-15m'
          ? `已執行每 15 分鐘自動備份（含素材自動連結）至「${boundFileName}」(${hhmm})`
          : `已備份專案與素材連結至「${boundFileName}」(${hhmm})`;

      syncBackupStatusToUI({ statusMessage: statusMsg });
      return true;
    } catch (err) {
      store.updateUI({
        statusMessage: `自動備份寫入提醒：請點擊上方「自動備份」重新確認檔案權限 (${err?.message || '寫入失敗'})`,
      });
      return false;
    } finally {
      isSaving = false;
    }
  }

  return {
    supportsFileSystemAccess,
    bindNewBackupFileHandle,
    bindDownloadFallbackMode,
    attachExistingFileHandle,
    performBackup,
    persistMediaItem: saveMediaItemToVault,
    getInfo: () => ({ mode, boundFileName, lastBackupAt }),
  };
}
