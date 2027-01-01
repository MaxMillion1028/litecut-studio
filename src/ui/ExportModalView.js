import { Icons } from './icons.js';
import { YOUTUBE_PRESETS, exportTimelineForYouTube } from '../engine/youtubeExporter.js';
import { formatTimecode } from '../core/timelineOps.js';

export function mountExportModalView(rootContainer, store, compositor, audioEngine) {
  const host = document.createElement('div');
  rootContainer.appendChild(host);

  let abortController = null;
  let lastExportBlob = null;
  let lastDownloadUrl = null;
  let lastDownloadFilename = '';
  let isExporting = false;

  function triggerAnchorDownload(url, filename) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 200);
  }

  async function saveBlobWithUserGesture(blob, url, filename) {
    if (!blob && !url) return;
    if (blob && typeof window.showSaveFilePicker === 'function') {
      try {
        const ext = filename.endsWith('.webm') ? '.webm' : '.mp4';
        const mime = ext === '.webm' ? 'video/webm' : 'video/mp4';
        const handle = await window.showSaveFilePicker({
          suggestedName: filename,
          types: [
            {
              description: `YouTube 影片檔案 (${ext})`,
              accept: { [mime]: [ext] },
            },
          ],
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        store.updateUI({ statusMessage: `已成功將影片儲存至「${handle.name}」` });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
        // Fall back to standard browser download if blocked
      }
    }
    if (url) {
      triggerAnchorDownload(url, filename);
    }
  }

  function cleanupDownloadUrl() {
    if (lastDownloadUrl) {
      try {
        URL.revokeObjectURL(lastDownloadUrl);
      } catch {
        // ignore
      }
      lastDownloadUrl = null;
    }
    lastExportBlob = null;
  }

  function closeModal() {
    if (isExporting) return;
    cleanupDownloadUrl();
    store.updateUI({ exportModalOpen: false });
  }

  function renderModal() {
    const state = store.getState();
    if (!state.ui.exportModalOpen) {
      host.innerHTML = '';
      return;
    }

    let selectedPreset = state.timeline.settings.resolution || '1080p';
    const safeDefaultName = (state.timeline.name || 'YouTube_成片')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .trim();

    host.innerHTML = `
      <div id="export-modal-backdrop" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="export-modal-heading">
        <div class="modal-card">
          <div class="modal-header">
            <h2 id="export-modal-heading" class="modal-title" style="display:flex;align-items:center;gap:8px;">
              <span style="color:var(--accent-deliver);display:inline-flex;">${Icons.youtube}</span>
              輸出 YouTube 標準影片 (DELIVER)
            </h2>
            <button id="btn-close-export" class="btn btn-sm btn-subtle">✕</button>
          </div>

          <div class="modal-body">
            <div class="field-row">
              <label class="field-label" for="inp-export-filename">輸出檔案名稱</label>
              <input id="inp-export-filename" class="input-control" type="text" value="${safeDefaultName}" />
            </div>

            <div class="field-label" style="margin-bottom:6px;">選擇 YouTube 輸出畫質規格 (16:9 MP4)</div>

            <div id="preset-1080p" class="preset-option-card ${selectedPreset === '1080p' ? 'selected' : ''}">
              <input type="radio" name="yt-preset" value="1080p" ${selectedPreset === '1080p' ? 'checked' : ''} />
              <div>
                <div style="font-weight:600;color:var(--text-primary);">${YOUTUBE_PRESETS['1080p'].label}</div>
                <div style="font-size:11px;color:var(--text-muted);">1920 × 1080 • 30fps • 8 Mbps H.264 + 多軌混音 48kHz 立體聲</div>
              </div>
            </div>

            <div id="preset-720p" class="preset-option-card ${selectedPreset === '720p' ? 'selected' : ''}">
              <input type="radio" name="yt-preset" value="720p" ${selectedPreset === '720p' ? 'checked' : ''} />
              <div>
                <div style="font-weight:600;color:var(--text-primary);">${YOUTUBE_PRESETS['720p'].label}</div>
                <div style="font-size:11px;color:var(--text-muted);">1280 × 720 • 30fps • 4.5 Mbps • 適合長片快速輸出與省記憶體</div>
              </div>
            </div>

            <div class="spec-box">
              <div>• <strong>影片總長：</strong>${formatTimecode(state.duration, 30)}（將合併所有未靜音之畫面軌、字幕軌與多條音訊軌）</div>
              <div>• <strong>穩定輸出保護：</strong>採用獨立匯出解碼器與逐幀釋放機制，輸出後可直接關閉視窗繼續剪輯。</div>
            </div>

            <div id="export-progress-panel" style="display:none;margin-top:14px;">
              <div style="display:flex;justify-content:space-between;font-size:12px;gap:8px;">
                <span id="export-status-text" style="color:var(--text-primary);font-weight:500;">準備輸出...</span>
                <span id="export-pct-text" class="field-value">0%</span>
              </div>
              <div class="progress-track">
                <div id="export-progress-bar" class="progress-fill" style="width:0%"></div>
              </div>
            </div>
          </div>

          <div class="modal-footer">
            <button id="btn-redownload-export" class="btn" style="display:none;background:hsl(152, 52%, 34%);border-color:rgba(255,255,255,0.25);color:#fff;font-weight:600;">
              ⬇ 儲存影片檔案至電腦
            </button>
            <button id="btn-cancel-export" class="btn btn-subtle">關閉</button>
            <button id="btn-start-export" class="btn btn-deliver">
              ${Icons.youtube} 開始輸出 MP4
            </button>
          </div>
        </div>
      </div>
    `;

    const card1080 = host.querySelector('#preset-1080p');
    const card720 = host.querySelector('#preset-720p');
    const inpName = host.querySelector('#inp-export-filename');
    const progressPanel = host.querySelector('#export-progress-panel');
    const statusText = host.querySelector('#export-status-text');
    const pctText = host.querySelector('#export-pct-text');
    const progressBar = host.querySelector('#export-progress-bar');
    const btnClose = host.querySelector('#btn-close-export');
    const btnCancel = host.querySelector('#btn-cancel-export');
    const btnStart = host.querySelector('#btn-start-export');
    const btnRedownload = host.querySelector('#btn-redownload-export');

    const selectPreset = (id) => {
      if (isExporting) return;
      selectedPreset = id;
      card1080.classList.toggle('selected', id === '1080p');
      card720.classList.toggle('selected', id === '720p');
      card1080.querySelector('input').checked = id === '1080p';
      card720.querySelector('input').checked = id === '720p';
    };

    card1080.addEventListener('click', () => selectPreset('1080p'));
    card720.addEventListener('click', () => selectPreset('720p'));

    btnClose.addEventListener('click', closeModal);
    btnCancel.addEventListener('click', () => {
      if (isExporting && abortController) {
        abortController.abort();
      } else {
        closeModal();
      }
    });

    btnRedownload.addEventListener('click', () => {
      saveBlobWithUserGesture(lastExportBlob, lastDownloadUrl, lastDownloadFilename);
    });

    btnStart.addEventListener('click', async () => {
      if (isExporting) return;
      const curState = store.getState();
      if (curState.duration <= 0.05) {
        progressPanel.style.display = 'block';
        statusText.textContent = '時間軸尚無內容，請先加入素材或點選「範例試剪」！';
        return;
      }

      cleanupDownloadUrl();
      isExporting = true;
      abortController = new AbortController();
      btnStart.disabled = true;
      btnClose.disabled = true;
      btnCancel.textContent = '取消輸出';
      btnRedownload.style.display = 'none';
      progressPanel.style.display = 'block';
      pctText.textContent = '1%';
      progressBar.style.width = '1%';
      statusText.textContent = '正在初始化硬體編碼引擎...';

      try {
        const result = await exportTimelineForYouTube({
          timeline: curState.timeline,
          mediaPool: curState.mediaPool,
          compositor,
          audioEngine,
          presetId: selectedPreset,
          signal: abortController.signal,
          onProgress: (info) => {
            pctText.textContent = `${info.percent}%`;
            progressBar.style.width = `${info.percent}%`;
            statusText.textContent = info.detail;
          },
        });

        const baseName = (inpName.value || 'YouTube_Video').trim() || 'YouTube_Video';
        lastDownloadFilename = `${baseName}_${selectedPreset}.${result.extension}`;
        lastExportBlob = result.blob;
        lastDownloadUrl = URL.createObjectURL(result.blob);

        // Attempt automatic browser download immediately AND display prominent manual Save button
        // (essential for Safari where async downloads >5s after click require a fresh click!)
        triggerAnchorDownload(lastDownloadUrl, lastDownloadFilename);

        const sizeMb = (result.blob.size / (1024 * 1024)).toFixed(2);
        statusText.textContent = `已完成輸出：${lastDownloadFilename} (${sizeMb} MB) — 若瀏覽器攔截自動下載，請點下方綠色「儲存影片檔案至電腦」按鈕！`;
        pctText.textContent = '100%';
        progressBar.style.width = '100%';
        btnRedownload.style.display = 'inline-flex';
        store.updateUI({ statusMessage: `成功輸出 YouTube 影片：${lastDownloadFilename} (${sizeMb} MB)` });
      } catch (err) {
        if (err?.name === 'AbortError') {
          statusText.textContent = '已取消輸出。';
        } else {
          statusText.textContent = `輸出發生錯誤：${err?.message || err}`;
        }
      } finally {
        isExporting = false;
        abortController = null;
        btnStart.disabled = false;
        btnClose.disabled = false;
        btnCancel.textContent = '關閉';
      }
    });
  }

  let wasOpen = false;
  store.subscribe((state) => {
    if (state.ui.exportModalOpen !== wasOpen) {
      wasOpen = state.ui.exportModalOpen;
      renderModal();
    }
  });
}
