/**
 * Non-Blocking Local Project & Binary Media Vault Auto-Backup Manager (v4).
 *
 * Guarantees:
 * - Every IndexedDB open/read/write has a strict timeout + onblocked + onversionchange release
 *   so a previous crashed or closed tab can NEVER lock or prevent the page from opening!
 * - Large media files are stored via zero-copy Blob structured clone in IndexedDB (capped safely),
 *   never base64-encoded on the main thread if > 2 MB.
 */

export const AUTO_BACKUP_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
const IDB_NAME = 'litecut_autobackup_db';
const IDB_VERSION = 2;
const IDB_STORE_BACKUPS = 'backups';
const IDB_STORE_MEDIA = 'media_vault';
const MAX_VAULT_BLOB_BYTES = 350 * 1024 * 1024; // 350 MB max single-blob IDB store guard

function withTimeout(promise, ms, fallbackValue = null) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallbackValue);
      }
    }, ms);

    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallbackValue);
        }
      });
  });
}

function makeMediaFingerprint(name, sizeBytes, type) {
  return `${name || ''}::${sizeBytes || 0}::${type || ''}`;
}

function openBackupIDBRaw() {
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
      req.onblocked = () => resolve(null);
      req.onsuccess = () => {
        const db = req.result;
        // Immediately close if another tab upgrades or resets DB so we NEVER block page reloads!
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
        };
        resolve(db);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function openBackupIDB(timeoutMs = 1800) {
  return withTimeout(openBackupIDBRaw(), timeoutMs, null);
}

export async function clearLocalBackupDatabase() {
  if (typeof indexedDB === 'undefined') return;
  await withTimeout(
    new Promise((resolve) => {
      try {
        const req = indexedDB.deleteDatabase(IDB_NAME);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
        req.onblocked = () => resolve(false);
      } catch {
        resolve(false);
      }
    }),
    1500,
    false
  );
}

async function writeSnapshotToIDB(key, payload) {
  const db = await openBackupIDB(2000);
  if (!db) return false;
  return withTimeout(
    new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_BACKUPS, 'readwrite');
        tx.objectStore(IDB_STORE_BACKUPS).put(payload, key);
        tx.oncomplete = () => {
          try {
            db.close();
          } catch {}
          resolve(true);
        };
        tx.onerror = () => {
          try {
            db.close();
          } catch {}
          resolve(false);
        };
        tx.onabort = () => {
          try {
            db.close();
          } catch {}
          resolve(false);
        };
      } catch {
        try {
          db.close();
        } catch {}
        resolve(false);
      }
    }),
    2500,
    false
  );
}

export async function readLatestSnapshotFromIDB() {
  const db = await openBackupIDB(1500);
  if (!db) return null;
  return withTimeout(
    new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_BACKUPS, 'readonly');
        const req = tx.objectStore(IDB_STORE_BACKUPS).get('latest_project');
        req.onsuccess = () => {
          try {
            db.close();
          } catch {}
          resolve(req.result || null);
        };
        req.onerror = () => {
          try {
            db.close();
          } catch {}
          resolve(null);
        };
      } catch {
        try {
          db.close();
        } catch {}
        resolve(null);
      }
    }),
    1500,
    null
  );
}

export async function saveMediaItemToVault(mediaItem) {
  if (!mediaItem?.id || (!mediaItem?.file && !mediaItem?.fileHandle)) return false;
  const size = mediaItem.sizeBytes || mediaItem.file?.size || 0;
  // Store raw File blob when <= 350 MB; for ultra-large files store FileSystemFileHandle without duplicating multi-GB blob
  const storeBlob = size <= MAX_VAULT_BLOB_BYTES ? mediaItem.file || null : null;
  if (!storeBlob && !mediaItem.fileHandle) return false;

  const db = await openBackupIDB(2000);
  if (!db) return false;

  return withTimeout(
    new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_MEDIA, 'readwrite');
        tx.objectStore(IDB_STORE_MEDIA).put({
          id: mediaItem.id,
          fingerprint: makeMediaFingerprint(mediaItem.name, size, mediaItem.type),
          name: mediaItem.name,
          type: mediaItem.type,
          sizeBytes: size,
          fileBlob: storeBlob,
          fileHandle: mediaItem.fileHandle || null,
          savedAt: Date.now(),
        });
        tx.oncomplete = () => {
          try {
            db.close();
          } catch {}
          resolve(true);
        };
        tx.onerror = () => {
          try {
            db.close();
          } catch {}
          resolve(false);
        };
      } catch {
        try {
          db.close();
        } catch {}
        resolve(false);
      }
    }),
    4000,
    false
  );
}

async function lookupMediaRecordInVault(descriptor) {
  const db = await openBackupIDB(1800);
  if (!db) return null;

  return withTimeout(
    new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_MEDIA, 'readonly');
        const store = tx.objectStore(IDB_STORE_MEDIA);
        const byIdReq = store.get(descriptor.id);

        byIdReq.onsuccess = () => {
          if (byIdReq.result?.fileBlob || byIdReq.result?.fileHandle) {
            try {
              db.close();
            } catch {}
            resolve(byIdReq.result);
            return;
          }
          const fp = makeMediaFingerprint(descriptor.name, descriptor.sizeBytes, descriptor.type);
          if (store.indexNames.contains('by_fingerprint')) {
            const idxReq = store.index('by_fingerprint').get(fp);
            idxReq.onsuccess = () => {
              try {
                db.close();
              } catch {}
              resolve(idxReq.result || null);
            };
            idxReq.onerror = () => {
              try {
                db.close();
              } catch {}
              resolve(null);
            };
          } else {
            try {
              db.close();
            } catch {}
            resolve(null);
          }
        };
        byIdReq.onerror = () => {
          try {
            db.close();
          } catch {}
          resolve(null);
        };
      } catch {
        try {
          db.close();
        } catch {}
        resolve(null);
      }
    }),
    2500,
    null
  );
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

export async function rehydrateBackupMediaItems(payload, loadLocalMediaFileFn) {
  const descriptors = Array.isArray(payload?.mediaDescriptors) ? payload.mediaDescriptors : [];
  const restoredItems = [];

  for (const desc of descriptors) {
    let fileObj = null;
    let handleObj = null;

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

    if (!fileObj && desc.embeddedDataUrl) {
      try {
        fileObj = await dataUrlToFile(desc.embeddedDataUrl, desc.name, desc.mimeType);
      } catch {
        fileObj = null;
      }
    }

    if (fileObj) {
      try {
        const loaded = await withTimeout(loadLocalMediaFileFn(fileObj), 10000, null);
        if (loaded) {
          const linkedItem = {
            ...loaded,
            id: desc.id,
            fileHandle: handleObj,
          };
          restoredItems.push(linkedItem);
        }
      } catch {
        // skip corrupted media cleanly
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

export async function serializeProjectBackupAsync(state, { embedCompactMedia = false } = {}) {
  // Only base64-embed tiny assets <= 2 MB inside .json text so JSON.stringify never spikes RAM!
  const MAX_EMBED_BYTES = 2 * 1024 * 1024;
  const mediaDescriptors = [];

  for (const m of state.mediaPool) {
    await saveMediaItemToVault(m);

    let embeddedDataUrl = undefined;
    const fSize = m.sizeBytes || m.file?.size || 0;
    if (embedCompactMedia && m.file && fSize > 0 && fSize <= MAX_EMBED_BYTES) {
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
      sizeBytes: fSize,
      hasAudio: m.hasAudio !== false,
      ...(embeddedDataUrl ? { embeddedDataUrl } : {}),
    });
  }

  return {
    app: 'LiteCut Studio',
    schemaVersion: 4,
    savedAt: new Date().toISOString(),
    timeline: state.timeline,
    mediaDescriptors,
  };
}

export function createBackupManager(store) {
  let fileHandle = null;
  let boundFileName = '';
  let mode = 'unbound';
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

  store.subscribe((state, reason) => {
    if (!state.ui.projectInitialized || state.ui.exportModalOpen) return;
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
      }, 1200);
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
      const idbSnapshot = await serializeProjectBackupAsync(state, { embedCompactMedia: false });
      await writeSnapshotToIDB('latest_project', idbSnapshot);

      if (trigger !== 'idb-only') {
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
          ? `已執行每 15 分鐘自動備份至「${boundFileName}」(${hhmm})`
          : `已備份專案與素材連結至「${boundFileName}」(${hhmm})`;

      syncBackupStatusToUI({ statusMessage: statusMsg });
      return true;
    } catch (err) {
      store.updateUI({
        statusMessage: `自動備份提醒：可按 ⌘+S 重新儲存備份 (${err?.message || '寫入失敗'})`,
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
