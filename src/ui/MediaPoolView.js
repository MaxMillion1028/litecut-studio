import { Icons } from './icons.js';
import { loadLocalMediaFile, generateDemoAssets } from '../engine/mediaLoader.js';
import {
  createMediaClip,
  createSubtitleClip,
  insertMediaSeparated,
  applyLinkedTransition,
  addTrack,
} from '../core/timelineOps.js';

function formatShortDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function mountMediaPoolView(container, store, backupManager = null) {
  container.innerHTML = `
    <div class="panel-header">
      <span class="panel-title">媒體池 MEDIA POOL</span>
      <button id="btn-load-demo" class="btn btn-sm btn-subtle" title="一鍵載入範例畫面、音樂與雙向轉場試剪">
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
        <div class="dropzone-hint">極速載入 • 自動綁定至本機備份保險箱免重連</div>
      </div>

      <div id="missing-media-banner" style="display:none;margin-bottom:10px;padding:8px 10px;border-radius:6px;background:rgba(242,169,59,0.12);border:1px solid rgba(242,169,59,0.4);font-size:11.5px;color:var(--text-primary);"></div>

      <div id="media-list" class="media-list"></div>
    </div>
  `;

  const fileInput = container.querySelector('#file-input-media');
  const btnImport = container.querySelector('#btn-import-media');
  const btnAddSub = container.querySelector('#btn-add-subtitle');
  const btnDemo = container.querySelector('#btn-load-demo');
  const dropzone = container.querySelector('#media-dropzone');
  const missingBanner = container.querySelector('#missing-media-banner');
  const listEl = container.querySelector('#media-list');

  async function handleFiles(fileList, fileHandles = []) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    store.updateUI({ statusMessage: `正在快速載入並綁定 ${files.length} 個本機素材...` });
    let addedCount = 0;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        const item = await loadLocalMediaFile(file);
        if (fileHandles[i]) item.fileHandle = fileHandles[i];
        const savedItem = store.addMediaItem(item);
        if (backupManager?.persistMediaItem) {
          await backupManager.persistMediaItem(savedItem);
        }
        addedCount += 1;
      } catch (err) {
        store.updateUI({ statusMessage: err.message || '讀取檔案失敗' });
      }
    }

    if (addedCount > 0) {
      store.updateUI({
        statusMessage: `成功載入並綁定 ${addedCount} 個素材（自動存檔已連結素材，下次開啟免重新拖入）`,
      });
    }
  }

  function appendMediaToTimeline(media) {
    let selectedId = null;
    let jumpTime = 0;
    let summaryMsg = '';
    const currentPlayhead = store.getState().ui.playhead || 0;

    store.commitTimeline((draft) => {
      const res = insertMediaSeparated({
        tracks: draft.tracks,
        clips: draft.clips,
        media,
        playheadTime: currentPlayhead,
      });
      draft.tracks = res.tracks;
      draft.clips = res.clips;
      selectedId = res.primaryClipId;
      const created = draft.clips.find((c) => c.id === selectedId);
      jumpTime = created ? created.startTime : 0;

      if (media.type === 'video') {
        summaryMsg = `已將「${media.name}」分離至 ${res.targetTrackName || '影片軌'} 與 ${res.audioTrackName || '音訊軌'}`;
      } else if (media.type === 'audio') {
        summaryMsg = res.autoBalancedMix
          ? `已將「${media.name}」放入獨立軌道 ${res.targetTrackName}（多軌同時播放，預設 55% 平衡音量不蓋過影片原音）`
          : `已將「${media.name}」放入 ${res.targetTrackName}`;
      } else {
        summaryMsg = `已將「${media.name}」放入 ${res.targetTrackName || '時間軸'}`;
      }
    }, null);

    store.updateUI((prev) => ({
      selectedClipId: selectedId,
      playhead: jumpTime,
      statusMessage: summaryMsg,
      seekGeneration: (prev.seekGeneration || 0) + 1,
    }));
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
    let subId = null;
    store.commitTimeline((draft) => {
      let subTrack = draft.tracks.find((t) => t.type === 'subtitle' && !t.locked);
      if (!subTrack) {
        draft.tracks = addTrack(draft.tracks, 'subtitle');
        subTrack = draft.tracks.find((t) => t.type === 'subtitle');
      }
      const sub = createSubtitleClip({
        trackId: subTrack.id,
        startTime: store.getState().ui.playhead || 0,
        duration: 3.5,
        text: '點擊右側檢查器修改字幕文字',
      });
      draft.clips.push(sub);
      subId = sub.id;
    }, '已在游標處新增字幕片段');
    store.updateUI({ selectedClipId: subId });
  });

  btnDemo.addEventListener('click', async () => {
    btnDemo.disabled = true;
    store.updateUI({ statusMessage: '正在建立範例剪接專案...' });
    try {
      const { scene1, scene2, bgm } = await generateDemoAssets();
      const s1Item = store.addMediaItem(scene1);
      const s2Item = store.addMediaItem(scene2);
      const bgmItem = store.addMediaItem(bgm);
      if (backupManager?.persistMediaItem) {
        await Promise.all([
          backupManager.persistMediaItem(s1Item),
          backupManager.persistMediaItem(s2Item),
          backupManager.persistMediaItem(bgmItem),
        ]);
      }

      let firstSubId = null;
      store.commitTimeline((draft) => {
        if (!draft.tracks.some((t) => t.type === 'video')) {
          draft.tracks = addTrack(draft.tracks, 'video');
        }
        if (!draft.tracks.some((t) => t.type === 'audio')) {
          draft.tracks = addTrack(draft.tracks, 'audio');
        }
        if (!draft.tracks.some((t) => t.type === 'subtitle')) {
          draft.tracks = addTrack(draft.tracks, 'subtitle');
        }

        const vTrackId = [...draft.tracks].reverse().find((t) => t.type === 'video').id;
        const aTrackId = draft.tracks.find((t) => t.type === 'audio').id;
        const tTrackId = draft.tracks.find((t) => t.type === 'subtitle').id;

        const c1 = createMediaClip({ trackId: vTrackId, media: scene1, startTime: 0, duration: 3.5 });
        c1.transitionIn = { type: 'fade', duration: 0.5 };

        const c2 = createMediaClip({ trackId: vTrackId, media: scene2, startTime: 3.5, duration: 3.5 });
        c2.transitionOut = { type: 'fade', duration: 0.5 };

        // Demonstrate linked bi-directional transition (c1 tail <-> c2 head both sync to slideLeft!)
        let linked = applyLinkedTransition([c1, c2], c1.id, 'out', {
          type: 'slideLeft',
          duration: 0.7,
        });

        const aClip = createMediaClip({ trackId: aTrackId, media: bgm, startTime: 0, duration: 7.0 });
        aClip.volume = 0.85;
        aClip.fadeIn = 0.5;
        aClip.fadeOut = 1.0;

        const s1 = createSubtitleClip({
          trackId: tTrackId,
          startTime: 0.25,
          duration: 2.9,
          text: '歡迎使用 LiteCut 輕量剪接室',
        });
        const s2 = createSubtitleClip({
          trackId: tTrackId,
          startTime: 3.6,
          duration: 3.0,
          text: '16 款開源中英字體 • 10 種雙向呼應轉場',
          style: { color: '#ffd859', fontFamily: "'Zen Maru Gothic', 'Noto Sans TC', sans-serif" },
        });
        firstSubId = s1.id;

        draft.clips = [...linked, aClip, s1, s2];
      }, '已載入範例專案 — 可在 3.5s 交界處預覽「向左推入」雙向呼應轉場');

      store.updateUI((prev) => ({
        playhead: 0.9,
        selectedClipId: firstSubId,
        seekGeneration: (prev.seekGeneration || 0) + 1,
      }));
    } finally {
      btnDemo.disabled = false;
    }
  });

  let lastMediaRef = null;
  let lastMissingRef = null;

  function render(state) {
    if (state.missingMedia !== lastMissingRef) {
      lastMissingRef = state.missingMedia;
      if (state.missingMedia && state.missingMedia.length > 0) {
        const names = state.missingMedia.map((m) => m.name.replace(/</g, '&lt;')).join('、');
        missingBanner.style.display = 'block';
        missingBanner.innerHTML = `<strong>待重新連結本機素材 (${state.missingMedia.length})：</strong>請將 <code>${names}</code> 拖入上方區塊，時間軸即會自動恢復畫面與音訊連結。`;
      } else {
        missingBanner.style.display = 'none';
      }
    }

    if (state.mediaPool === lastMediaRef) return;
    lastMediaRef = state.mediaPool;

    if (state.mediaPool.length === 0) {
      listEl.innerHTML = `
        <div style="text-align:center;color:var(--text-muted);font-size:11.5px;padding:12px 4px;">
          尚無素材。匯入影片後放入時間軸將自動分離為「畫面軌」與「音訊軌」。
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
          ? `影片 ${media.width}×${media.height} (自動分軌)`
          : media.type === 'image'
            ? `圖片 ${media.width}×${media.height}`
            : '獨立音訊';

      card.innerHTML = `
        <div class="media-thumb">
          ${media.thumbUrl ? `<img src="${media.thumbUrl}" alt="${media.name}" />` : Icons.audio}
          <span class="media-badge">${
            media.type === 'image' ? 'IMG' : formatShortDuration(media.duration)
          }</span>
        </div>
        <div class="media-info">
          <div class="media-name" title="${media.name}">${media.name}</div>
          <div class="media-meta">${typeLabel}</div>
        </div>
        <div class="media-card-btns">
          <button class="btn btn-sm btn-icon btn-add-track" title="加入時間軸（影片自動分離音軌）">${Icons.plus}</button>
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
