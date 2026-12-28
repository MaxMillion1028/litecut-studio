import { Icons } from './icons.js';
import { loadLocalMediaFile, generateDemoAssets } from '../engine/mediaLoader.js';
import { createMediaClip, createSubtitleClip } from '../core/timelineOps.js';

function formatShortDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function findNextInsertionTime(clips, trackId, fallbackTime = 0) {
  const onTrack = clips.filter((c) => c.trackId === trackId);
  if (onTrack.length === 0) return Math.max(0, fallbackTime);
  let end = 0;
  for (const c of onTrack) {
    const e = c.startTime + c.duration;
    if (e > end) end = e;
  }
  return Number(end.toFixed(3));
}

export function mountMediaPoolView(container, store) {
  container.innerHTML = `
    <div class="panel-header">
      <span class="panel-title">媒體池 MEDIA POOL</span>
      <button id="btn-load-demo" class="btn btn-sm btn-subtle" title="一鍵載入範例畫面、音樂與字幕試剪">
        ${Icons.sparkles} 範例試剪
      </button>
    </div>
    <div class="panel-body">
      <input
        id="file-input-media"
        type="file"
        multiple
        accept="video/*,audio/*,image/*,.mov,.mp4,.m4v,.webm,.mp3,.wav,.m4a,.aac,.png,.jpg,.jpeg,.webp"
        style="display:none"
      />
      <div class="media-actions-bar">
        <button id="btn-import-media" class="btn">
          ${Icons.upload} 匯入影音/圖
        </button>
        <button id="btn-add-subtitle" class="btn">
          ${Icons.subtitle} ＋新增字幕
        </button>
      </div>

      <div id="media-dropzone" class="dropzone" role="button" tabindex="0" aria-label="拖放影片、音訊或圖片至此">
        <div class="dropzone-title">拖放本機影片 / 音樂 / 圖片</div>
        <div class="dropzone-hint">零上傳免等待 • 支援 MP4 / MOV / MP3 / WAV / PNG / JPG</div>
      </div>

      <div id="media-list" class="media-list"></div>
    </div>
  `;

  const fileInput = container.querySelector('#file-input-media');
  const btnImport = container.querySelector('#btn-import-media');
  const btnAddSub = container.querySelector('#btn-add-subtitle');
  const btnDemo = container.querySelector('#btn-load-demo');
  const dropzone = container.querySelector('#media-dropzone');
  const listEl = container.querySelector('#media-list');

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    store.updateUI({ statusMessage: `正在載入 ${files.length} 個本機檔案...` });
    let addedCount = 0;

    for (const file of files) {
      try {
        const item = await loadLocalMediaFile(file);
        store.addMediaItem(item);
        addedCount += 1;
      } catch (err) {
        store.updateUI({ statusMessage: err.message || '讀取檔案失敗' });
      }
    }

    if (addedCount > 0) {
      store.updateUI({
        statusMessage: `成功載入 ${addedCount} 個素材（點擊「＋」或拖入下方軌道開始剪接）`,
      });
    }
  }

  function appendMediaToTimeline(media) {
    const { timeline, ui } = store.getState();
    const targetTrackId = media.type === 'audio' ? 'a1' : 'v1';
    const insertAt = findNextInsertionTime(timeline.clips, targetTrackId, 0);
    const clip = createMediaClip({
      trackId: targetTrackId,
      media,
      startTime: insertAt,
    });

    store.commitTimeline((draft) => {
      draft.clips.push(clip);
    }, `已將「${media.name}」加入軌道 ${targetTrackId.toUpperCase()}`);

    store.updateUI({
      selectedClipId: clip.id,
      playhead: clip.startTime,
    });
  }

  btnImport.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', async (e) => {
    await handleFiles(e.target.files);
    fileInput.value = '';
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
  dropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) {
      await handleFiles(e.dataTransfer.files);
    }
  });

  btnAddSub.addEventListener('click', () => {
    const { ui } = store.getState();
    const sub = createSubtitleClip({
      trackId: 't1',
      startTime: ui.playhead || 0,
      duration: 3.5,
      text: '點擊右側檢查器修改字幕文字',
    });
    store.commitTimeline((draft) => {
      draft.clips.push(sub);
    }, '已在游標處新增字幕片段');
    store.updateUI({ selectedClipId: sub.id });
  });

  btnDemo.addEventListener('click', async () => {
    btnDemo.disabled = true;
    store.updateUI({ statusMessage: '正在建立範例剪接專案...' });
    try {
      const { scene1, scene2, bgm } = await generateDemoAssets();
      store.addMediaItem(scene1);
      store.addMediaItem(scene2);
      store.addMediaItem(bgm);

      const c1 = createMediaClip({ trackId: 'v1', media: scene1, startTime: 0, duration: 3.5 });
      c1.transitionIn = { type: 'fade', duration: 0.6 };

      const c2 = createMediaClip({ trackId: 'v1', media: scene2, startTime: 3.5, duration: 3.5 });
      c2.transitionIn = { type: 'dissolve', duration: 0.8 };
      c2.transitionOut = { type: 'fade', duration: 0.6 };

      const aClip = createMediaClip({ trackId: 'a2', media: bgm, startTime: 0, duration: 7.0 });
      aClip.volume = 0.85;
      aClip.fadeIn = 0.6;
      aClip.fadeOut = 1.0;

      const s1 = createSubtitleClip({
        trackId: 't1',
        startTime: 0.3,
        duration: 2.9,
        text: '歡迎使用 LiteCut 輕量剪接室',
      });
      const s2 = createSubtitleClip({
        trackId: 't1',
        startTime: 3.6,
        duration: 3.0,
        text: '支援字幕自由縮放、變色與 YouTube MP4 輸出',
        style: { color: '#ffd859' },
      });

      store.commitTimeline((draft) => {
        draft.clips = [c1, c2, aClip, s1, s2];
      }, '已載入範例專案 — 按空白鍵即可預覽，或點右上角輸出 MP4');

      store.updateUI({ playhead: 0.9, selectedClipId: s1.id });
    } finally {
      btnDemo.disabled = false;
    }
  });

  let lastMediaRef = null;

  function render(state) {
    if (state.mediaPool === lastMediaRef) return;
    lastMediaRef = state.mediaPool;

    if (state.mediaPool.length === 0) {
      listEl.innerHTML = `
        <div style="text-align:center;color:var(--text-muted);font-size:11.5px;padding:12px 4px;">
          尚無素材。您可以匯入本機影片，或點擊右上角「範例試剪」立即體驗。
        </div>
      `;
      return;
    }

    listEl.innerHTML = '';
    for (const media of state.mediaPool) {
      const card = document.createElement('div');
      card.className = 'media-card';
      card.draggable = true;
      card.dataset.mediaId = media.id;

      const typeLabel =
        media.type === 'video'
          ? `${media.width}×${media.height}`
          : media.type === 'image'
            ? `圖片 ${media.width}×${media.height}`
            : '音訊軌';

      card.innerHTML = `
        <div class="media-thumb">
          ${
            media.thumbUrl
              ? `<img src="${media.thumbUrl}" alt="${media.name}" />`
              : Icons.audio
          }
          <span class="media-badge">${
            media.type === 'image' ? 'IMG' : formatShortDuration(media.duration)
          }</span>
        </div>
        <div class="media-info">
          <div class="media-name" title="${media.name}">${media.name}</div>
          <div class="media-meta">${typeLabel}</div>
        </div>
        <div class="media-card-btns">
          <button class="btn btn-sm btn-icon btn-add-track" title="加入時間軸">${Icons.plus}</button>
          <button class="btn btn-sm btn-icon btn-subtle btn-del-media" title="移除素材">${Icons.trash}</button>
        </div>
      `;

      card.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('application/x-litecut-media', media.id);
        e.dataTransfer.effectAllowed = 'copy';
      });

      card.querySelector('.btn-add-track').addEventListener('click', (e) => {
        e.stopPropagation();
        appendMediaToTimeline(media);
      });

      card.querySelector('.btn-del-media').addEventListener('click', (e) => {
        e.stopPropagation();
        store.removeMediaItem(media.id);
      });

      card.addEventListener('dblclick', () => appendMediaToTimeline(media));
      listEl.appendChild(card);
    }
  }

  store.subscribe(render);
  render(store.getState());
}
