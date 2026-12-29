/**
 * Local Project Auto-Backup Manager.
 * Binds to a local file path on the user's Mac via File System Access API (showSaveFilePicker)
 * with IndexedDB + automatic download fallback for browsers without native FileSystemFileHandle (e.g. Safari),
 * and writes full project progress automatically every 15 minutes (plus Cmd+S manual save).
 */

export const AUTO_BACKUP_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
const IDB_NAME = 'litecut_autobackup_db';
const IDB_STORE = 'backups';

function openBackupIDB() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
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
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(payload, key);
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
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get('latest_project');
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

function formatHHMM(date = new Date()) {
  return [date.getHours(), date.getMinutes()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

export function serializeProjectBackup(state) {
  const mediaDescriptors = state.mediaPool.map((m) => ({
    id: m.id,
    name: m.name,
    type: m.type,
    duration: m.duration,
    width: m.width || 0,
    height: m.height || 0,
    sizeBytes: m.sizeBytes || 0,
    hasAudio: m.hasAudio !== false,
  }));

  return {
    app: 'LiteCut Studio',
    schemaVersion: 2,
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

  /**
   * Prompts user to choose exact local file path on their Mac via native Save dialog.
   */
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

  /**
   * Fallback for Safari or environments without showSaveFilePicker:
   * saves initial backup file to local Downloads folder + IndexedDB + 15-min auto download.
   */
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

  /**
   * Binds an existing FileSystemFileHandle when opening a .litecut.json project in Chrome/Edge.
   */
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
      const snapshot = serializeProjectBackup(state);
      const jsonText = JSON.stringify(snapshot, null, 2);

      // Always mirror to local IndexedDB as an extra crash shield
      await writeSnapshotToIDB('latest_project', snapshot);

      if (mode === 'file-handle' && fileHandle) {
        // Verify write permission (auto-granted for showSaveFilePicker handles)
        if (typeof fileHandle.queryPermission === 'function') {
          const perm = await fileHandle.queryPermission({ mode: 'readwrite' });
          if (perm !== 'granted' && trigger === 'manual' && fileHandle.requestPermission) {
            await fileHandle.requestPermission({ mode: 'readwrite' });
          }
        }
        const writable = await fileHandle.createWritable();
        await writable.write(jsonText);
        await writable.close();
      } else if (mode === 'browser-download' && trigger !== 'idb-only') {
        triggerJsonDownload(jsonText, boundFileName || '專案自動備份.litecut.json');
      }

      lastBackupAt = new Date();
      const hhmm = formatHHMM(lastBackupAt);
      const statusMsg =
        trigger === 'auto-15m'
          ? `已執行每 15 分鐘自動備份至「${boundFileName}」(${hhmm})`
          : `已備份專案進度至本機檔案「${boundFileName}」(${hhmm})`;

      syncBackupStatusToUI({ statusMessage: statusMsg });
      return true;
    } catch (err) {
      store.updateUI({
        statusMessage: `自動備份寫入提醒：請點擊上方「立即備份」重新確認檔案權限 (${err?.message || '寫入失敗'})`,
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
    getInfo: () => ({ mode, boundFileName, lastBackupAt }),
  };
}
