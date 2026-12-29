import { Icons } from './icons.js';
import { readLatestSnapshotFromIDB } from '../core/backupManager.js';

export function mountProjectSetupModalView(rootContainer, store, backupManager) {
  const host = document.createElement('div');
  rootContainer.appendChild(host);

  async function loadBackupPayloadIntoStore(payload, fileHandleOrNull, fallbackFilename) {
    if (!payload || !payload.timeline || !Array.isArray(payload.timeline.tracks)) {
      throw new Error('備份檔案格式不正確，請選擇有效的 .litecut.json 專案檔。');
    }

    store.restoreFromBackup(payload);
    backupManager.attachExistingFileHandle(fileHandleOrNull, fallbackFilename);

    const missingCount = (payload.mediaDescriptors || []).length;
    store.updateUI({
      projectInitialized: true,
      selectedClipId: null,
      playhead: 0,
      statusMessage:
        missingCount > 0
          ? `已還原專案「${payload.timeline.name}」— 請在左側媒體池重新匯入原始影音檔即可自動連結時間軸`
          : `已載入專案「${payload.timeline.name}」並啟動每 15 分鐘自動備份`,
    });
  }

  async function renderModal() {
    const state = store.getState();
    if (state.ui.projectInitialized) {
      host.innerHTML = '';
      return;
    }

    const idbRecovery = await readLatestSnapshotFromIDB();
    // Re-check after async IDB read in case projectInitialized changed
    if (store.getState().ui.projectInitialized) {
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
              為確保長時間剪接不因瀏覽器關閉或斷電遺失心血，開始前請先建立專案並設定<strong>本機自動備份檔案位置</strong>。系統將<strong>每 15 分鐘自動將最新剪接進度備份至您的電腦</strong>（亦可隨時按 <kbd>⌘ + S</kbd> 立即備份）。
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
                  ? `<div>• <strong>本機指定位置靜默備份：</strong>點擊下方主按鈕後，請在彈出的 Mac 視窗選擇要存放備份檔的資料夾（如桌面或影片專案資料夾），之後每 15 分鐘會直接自動覆寫更新該檔案。</div>`
                  : `<div>• <strong>自動下載與本機快取雙重備份：</strong>您目前的瀏覽器將自動把 <code>.litecut.json</code> 備份檔存入您的本機下載位置，並每 15 分鐘自動更新備份（若使用 Chrome 開啟可指定任意資料夾靜默覆寫）。</div>`
              }
            </div>

            <div id="setup-error-msg" style="display:none;margin-top:10px;padding:8px 10px;border-radius:4px;background:rgba(235,87,87,0.16);border:1px solid rgba(235,87,87,0.45);color:#ff9b9b;font-size:11.5px;"></div>

            <input id="inp-open-backup-file" type="file" accept=".json,application/json" style="display:none" />

            ${
              idbRecovery?.timeline
                ? `
            <div style="margin-top:12px;padding:9px 12px;border-radius:6px;background:rgba(242,169,59,0.11);border:1px solid rgba(242,169,59,0.35);display:flex;align-items:center;justify-content:space-between;gap:10px;">
              <div style="font-size:11.5px;color:var(--text-primary);">
                偵測到上次的本機自動快取：<strong>${(idbRecovery.timeline.name || '').replace(/</g, '&lt;')}</strong>
              </div>
              <button id="btn-recover-idb" class="btn btn-sm btn-active">還原上次進度</button>
            </div>
            `
                : ''
            }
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
    const btnRecoverIdb = host.querySelector('#btn-recover-idb');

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
          statusMessage: `專案「${name}」已建立 — 已啟動每 15 分鐘本機自動備份`,
        });
      } catch (err) {
        if (err?.name === 'AbortError') {
          showErr('您尚未選擇備份檔案儲存位置；請選擇一個本機位置（或點擊「存入預設下載位置並開始」）以確保進度安全。');
        } else {
          // Automatically fall back to browser download backup if File Picker is blocked by iframe/webview policy
          await backupManager.bindDownloadFallbackMode(name);
          store.updateUI({
            projectInitialized: true,
            statusMessage: `專案「${name}」已建立 — 已啟動每 15 分鐘自動備份下載`,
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
          const file = await handle.getFile();
          const parsed = JSON.parse(await file.text());
          await loadBackupPayloadIntoStore(parsed, handle, file.name);
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
          // Fall through to standard file input if blocked
        }
      }
      fileInputBackup.click();
    });

    fileInputBackup.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      fileInputBackup.value = '';
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        await loadBackupPayloadIntoStore(parsed, null, file.name);
      } catch (err) {
        showErr(err?.message || '讀取備份檔失敗，請確認檔案為 .litecut.json 格式。');
      }
    });

    if (btnRecoverIdb && idbRecovery) {
      btnRecoverIdb.addEventListener('click', async () => {
        try {
          const fallbackName = `${idbRecovery.timeline.name || '還原專案'}_自動備份.litecut.json`;
          store.restoreFromBackup(idbRecovery);
          await backupManager.bindDownloadFallbackMode(
            idbRecovery.timeline.name || '還原專案',
            { skipInitialDownload: true }
          );
          store.updateUI({
            projectInitialized: true,
            backupFileName: fallbackName,
            statusMessage: `已還原上次進度「${idbRecovery.timeline.name}」並啟動每 15 分鐘自動備份`,
          });
        } catch (err) {
          showErr(err?.message || '還原失敗');
        }
      });
    }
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
