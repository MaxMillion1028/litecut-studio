import { Icons } from './icons.js';
import { YOUTUBE_PRESETS, exportTimelineForYouTube } from '../engine/youtubeExporter.js';
import { formatTimecode } from '../core/timelineOps.js';

export function mountExportModalView(rootContainer, store, compositor, audioEngine) {
  const host = document.createElement('div');
  rootContainer.appendChild(host);

  let abortController = null;
  let lastDownloadUrl = null;
  let lastDownloadFilename = '';
  let isExporting = false;

  function triggerBrowserDownload(url, filename) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function closeModal() {
    if (isExporting) return;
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
                <div style="font-size:11px;color:var(--text-muted);">1920 × 1080 • 30fps • 8 Mbps H.264 + AAC 48kHz 立體聲</div>
              </div>
            </div>

            <div id="preset-720p" class="preset-option-card ${selectedPreset === '720p' ? 'selected' : ''}">
              <input type="radio" name="yt-preset" value="720p" ${selectedPreset === '720p' ? 'checked' : ''} />
              <div>
                <div style="font-weight:600;color:var(--text-primary);">${YOUTUBE_PRESETS['720p'].label}</div>
                <div style="font-size:11px;color:var(--text-muted);">1280 × 720 • 30fps • 4.5 Mbps • 適合長片快速輸出</div>
              </div>
            </div>

            <div class="spec-box">
              <div>• <strong>影片總長：</strong>${formatTimecode(state.duration, 30)}（共 ${state.timeline.clips.length} 個剪接片段）</div>
              <div>• <strong>硬體加速：</strong>自動呼叫 M1 VideoToolbox 硬體編碼器與 FastStart 標頭最佳化，可直接拖入 YouTube Studio 上傳。</div>
            </div>

            <div id="export-progress-panel" style="display:none;margin-top:14px;">
              <div style="display:flex;justify-content:space-between;font-size:12px;">
                <span id="export-status-text" style="color:var(--text-primary);font-weight:500;">準備輸出...</span>
                <span id="export-pct-text" class="field-value">0%</span>
              </div>
              <div class="progress-track">
                <div id="export-progress-bar" class="progress-fill" style="width:0%"></div>
              </div>
            </div>
          </div>

          <div class="modal-footer">
            <button id="btn-redownload-export" class="btn" style="display:none;">再次儲存檔案</button>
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
      if (lastDownloadUrl) {
        triggerBrowserDownload(lastDownloadUrl, lastDownloadFilename);
      }
    });

    btnStart.addEventListener('click', async () => {
      if (isExporting) return;
      const curState = store.getState();
      if (curState.duration <= 0.05) {
        progressPanel.style.display = 'block';
        statusText.textContent = '時間軸尚無內容，請先加入素材或點選「範例試剪」！';
        return;
      }

      isExporting = true;
      abortController = new AbortController();
      btnStart.disabled = true;
      btnClose.disabled = true;
      btnCancel.textContent = '取消輸出';
      btnRedownload.style.display = 'none';
      progressPanel.style.display = 'block';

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

        if (lastDownloadUrl) {
          try {
            URL.revokeObjectURL(lastDownloadUrl);
          } catch {
            // ignore
          }
        }

        const baseName = (inpName.value || 'YouTube_Video').trim() || 'YouTube_Video';
        lastDownloadFilename = `${baseName}_${selectedPreset}.${result.extension}`;
        lastDownloadUrl = URL.createObjectURL(result.blob);

        triggerBrowserDownload(lastDownloadUrl, lastDownloadFilename);

        const sizeMb = (result.blob.size / (1024 * 1024)).toFixed(2);
        statusText.textContent = `已完成並自動下載：${lastDownloadFilename} (${sizeMb} MB)`;
        pctText.textContent = '100%';
        progressBar.style.width = '100%';
        btnRedownload.style.display = 'inline-flex';
        store.updateUI({ statusMessage: `成功輸出 YouTube 影片：${lastDownloadFilename}` });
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
