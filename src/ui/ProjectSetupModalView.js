import { Icons } from './icons.js';
import {
  readLatestSnapshotFromIDB,
  rehydrateBackupMediaItems,
  clearLocalBackupDatabase,
} from '../core/backupManager.js';
import { loadLocalMediaFile } from '../engine/mediaLoader.js';

export function mountProjectSetupModalView(rootContainer, store, backupManager) {
  const host = document.createElement('div');
  rootContainer.appendChild(host);

  async function restoreProjectWithVaultMedia(payload, fileHandleOrNull, fallbackFilename) {
    if (!payload || !payload.timeline || !Array.isArray(payload.timeline.tracks)) {
      throw new Error('備份檔案格式不正確，請選擇有效的 .litecut.json 專案檔。');
    }

    const restoredMediaList = await rehydrateBackupMediaItems(payload, loadLocalMediaFile);
    store.replaceMediaPool(restoredMediaList);
    store.restoreFromBackup(payload);
    backupManager.attachExistingFileHandle(fileHandleOrNull, fallbackFilename);

    const remainingMissing = store.getState().missingMedia.length;
    store.updateUI({
      projectInitialized: true,
      selectedClipId: null,
      playhead: 0,
      statusMessage:
        remainingMissing === 0
          ? `已完整還原專案「${payload.timeline.name}」並自動連結全部 ${restoredMediaList.length} 個影音素材！`
          : `已還原專案「${payload.timeline.name}」（已自動連結 ${restoredMediaList.length} 個素材）`,
    });
  }

  /**
   * Renders the setup modal SYNCHRONOUSLY (< 1ms) so the page ALWAYS opens instantaneously
   * even if IndexedDB is busy, then populates the recovery banner asynchronously!
   */
  function renderModal() {
    const state = store.getState();
    if (state.ui.projectInitialized) {
      host.innerHTML = '';
      return;
    }

    const today = new Date().toISOString().slice(0, 10);
    const defaultName = `YouTube剪接專案_${today}`;
    const hasFS = backupManager.supportsFileSystemAccess;

    host.innerHTML = `
      <div id="project-setup-modal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="setup-modal-title">
        <div class="modal-card" style="max-width:540px;">
          <div class="modal-header">
            <h2 id="setup-modal-title" class="modal-title" style="display:flex;align-items:center;gap:8px;">
              <span class="brand-mark" style="width:22px;height:22px;">${Icons.logo}</span>
              開始剪輯前：建立專案與設定本機自動備份
            </h2>
          </div>

          <div class="modal-body">
            <div style="font-size:12px;color:var(--text-secondary);margin-bottom:14px;line-height:1.55;">
              開始前請先建立專案並設定<strong>本機自動備份檔案位置</strong>。系統會將匯入的<strong>影音素材自動綁定於本機素材保險箱</strong>，並<strong>每 15 分鐘自動備份最新進度</strong>（下次還原時自動連結所有影片與音訊，無須重新拖入素材！）。
            </div>

            <div class="field-row">
              <label class="field-label" for="inp-setup-project-name">專案名稱（必填）</label>
              <input id="inp-setup-project-name" class="input-control" type="text" value="${defaultName}" placeholder="例如：沖繩旅遊Vlog_第一集" />
            </div>

            <div class="field-row">
              <label class="field-label" for="sel-setup-resolution">預設 YouTube 輸出畫質規格</label>
              <select id="sel-setup-resolution" class="select-control">
                <option value="1080p" selected>YouTube 1080p Full HD (1920 × 1080 • 16:9)</option>
                <option value="720p">YouTube 720p HD (1280 × 720 • 輕快省空間)</option>
              </select>
            </div>

            <div class="spec-box" style="margin-top:12px;">
              ${
                hasFS
                  ? `<div>• <strong>本機指定位置靜默備份＋自動連結素材：</strong>選擇存放備份檔的資料夾後，每 15 分鐘（或按 <kbd>⌘+S</kbd>）會自動覆寫更新備份並同步保存本機影音素材連結。</div>`
                  : `<div>• <strong>自動備份與本機素材保險箱：</strong>自動將備份檔存入本機下載位置並將影音素材保存在瀏覽器本機保險箱，還原時自動恢復畫面與音訊連結。</div>`
              }
            </div>

            <div id="setup-error-msg" style="display:none;margin-top:10px;padding:8px 10px;border-radius:4px;background:rgba(235,87,87,0.16);border:1px solid rgba(235,87,87,0.45);color:#ff9b9b;font-size:11.5px;"></div>

            <input id="inp-open-backup-file" type="file" accept=".json,application/json" style="display:none" />

            <div id="idb-recovery-banner" style="display:none;margin-top:12px;padding:9px 12px;border-radius:6px;background:rgba(242,169,59,0.11);border:1px solid rgba(242,169,59,0.35);align-items:center;justify-content:space-between;gap:8px;">
              <div style="font-size:11.5px;color:var(--text-primary);min-width:0;">
                偵測到上次自動存檔：<strong id="idb-recovery-name"></strong>
              </div>
              <div style="display:flex;gap:5px;flex-shrink:0;">
                <button id="btn-recover-idb" class="btn btn-sm btn-active">一鍵還原專案與素材</button>
                <button id="btn-clear-idb" class="btn btn-sm btn-subtle" title="清除舊快取重新開始">清除</button>
              </div>
            </div>
          </div>

          <div class="modal-footer" style="justify-content:space-between;flex-wrap:wrap;">
            <button id="btn-open-existing-backup" class="btn">
              ${Icons.upload} 開啟既有備份檔 (.json)
            </button>

            <div style="display:flex;align-items:center;gap:8px;">
              ${
                hasFS
                  ? `<button id="btn-setup-default-folder" class="btn btn-subtle" title="直接儲存至瀏覽器預設下載位置並開始">存入預設下載位置並開始</button>`
                  : ''
              }
              <button id="btn-bind-backup-start" class="btn btn-deliver">
                ${hasFS ? '選擇本機備份位置並開始剪輯' : '建立本機備份檔並開始剪輯'}
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    const inpName = host.querySelector('#inp-setup-project-name');
    const selRes = host.querySelector('#sel-setup-resolution');
    const errBox = host.querySelector('#setup-error-msg');
    const btnStart = host.querySelector('#btn-bind-backup-start');
    const btnDefaultFolder = host.querySelector('#btn-setup-default-folder');
    const btnOpenExisting = host.querySelector('#btn-open-existing-backup');
    const fileInputBackup = host.querySelector('#inp-open-backup-file');
    const recoveryBanner = host.querySelector('#idb-recovery-banner');
    const recoveryNameEl = host.querySelector('#idb-recovery-name');
    const btnRecoverIdb = host.querySelector('#btn-recover-idb');
    const btnClearIdb = host.querySelector('#btn-clear-idb');

    let cachedRecovery = null;

    // Probe IndexedDB asynchronously WITHOUT blocking UI render!
    readLatestSnapshotFromIDB().then((idbRecovery) => {
      if (store.getState().ui.projectInitialized || !host.contains(recoveryBanner)) return;
      if (idbRecovery?.timeline) {
        cachedRecovery = idbRecovery;
        recoveryNameEl.textContent = idbRecovery.timeline.name || '未命名專案';
        recoveryBanner.style.display = 'flex';
      }
    });

    const showErr = (msg) => {
      errBox.style.display = 'block';
      errBox.textContent = msg;
    };

    const applyProjectHeaderSettings = () => {
      const name = inpName.value.trim();
      if (!name) {
        showErr('請先輸入專案名稱再開始剪輯。');
        inpName.focus();
        return null;
      }
      const res = selRes.value || '1080p';
      store.replaceMediaPool([]);
      store.initializeNewProject({ name, resolution: res });
      return name;
    };

    btnStart.addEventListener('click', async () => {
      errBox.style.display = 'none';
      const name = applyProjectHeaderSettings();
      if (!name) return;

      try {
        btnStart.disabled = true;
        await backupManager.bindNewBackupFileHandle(name);
        store.updateUI({
          projectInitialized: true,
          statusMessage: `專案「${name}」已建立 — 已啟動每 15 分鐘自動備份與素材自動連結`,
        });
      } catch (err) {
        if (err?.name === 'AbortError') {
          showErr('您尚未選擇備份檔案儲存位置；請選擇一個本機位置（或點擊「存入預設下載位置並開始」）以確保進度安全。');
        } else {
          await backupManager.bindDownloadFallbackMode(name);
          store.updateUI({
            projectInitialized: true,
            statusMessage: `專案「${name}」已建立 — 已啟動每 15 分鐘自動備份與素材自動連結`,
          });
        }
      } finally {
        btnStart.disabled = false;
      }
    });

    if (btnDefaultFolder) {
      btnDefaultFolder.addEventListener('click', async () => {
        errBox.style.display = 'none';
        const name = applyProjectHeaderSettings();
        if (!name) return;
        await backupManager.bindDownloadFallbackMode(name);
        store.updateUI({
          projectInitialized: true,
          statusMessage: `專案「${name}」已建立 — 已下載初始備份檔並啟動每 15 分鐘自動備份`,
        });
      });
    }

    btnOpenExisting.addEventListener('click', async () => {
      errBox.style.display = 'none';
      if (typeof window.showOpenFilePicker === 'function') {
        try {
          const [handle] = await window.showOpenFilePicker({
            types: [
              {
                description: 'LiteCut 專案備份檔',
                accept: { 'application/json': ['.json'] },
              },
            ],
            multiple: false,
          });
          if (!handle) return;
          btnOpenExisting.disabled = true;
          const file = await handle.getFile();
          const parsed = JSON.parse(await file.text());
          await restoreProjectWithVaultMedia(parsed, handle, file.name);
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
        } finally {
          btnOpenExisting.disabled = false;
        }
      }
      fileInputBackup.click();
    });

    fileInputBackup.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      fileInputBackup.value = '';
      if (!file) return;
      try {
        btnOpenExisting.disabled = true;
        const parsed = JSON.parse(await file.text());
        await restoreProjectWithVaultMedia(parsed, null, file.name);
      } catch (err) {
        showErr(err?.message || '讀取備份檔失敗，請確認檔案為 .litecut.json 格式。');
      } finally {
        btnOpenExisting.disabled = false;
      }
    });

    btnRecoverIdb.addEventListener('click', async () => {
      if (!cachedRecovery) return;
      try {
        btnRecoverIdb.disabled = true;
        btnRecoverIdb.textContent = '正在連結素材...';
        const fallbackName = `${cachedRecovery.timeline.name || '還原專案'}_自動備份.litecut.json`;
        await restoreProjectWithVaultMedia(cachedRecovery, null, fallbackName);
        await backupManager.bindDownloadFallbackMode(
          cachedRecovery.timeline.name || '還原專案',
          { skipInitialDownload: true }
        );
      } catch (err) {
        showErr(err?.message || '還原失敗');
      } finally {
        if (btnRecoverIdb) {
          btnRecoverIdb.disabled = false;
          btnRecoverIdb.textContent = '一鍵還原專案與素材';
        }
      }
    });

    btnClearIdb.addEventListener('click', async () => {
      recoveryBanner.style.display = 'none';
      cachedRecovery = null;
      await clearLocalBackupDatabase();
    });
  }

  let lastInit = null;
  store.subscribe((state) => {
    if (state.ui.projectInitialized !== lastInit) {
      lastInit = state.ui.projectInitialized;
      renderModal();
    }
  });
  renderModal();
}
