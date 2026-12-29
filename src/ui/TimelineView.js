import { Icons } from './icons.js';
import { getTransitionShortLabel } from '../engine/compositor.js';
import {
  splitClipAtTime,
  trimClipEdge,
  moveClip,
  findSnapTime,
  insertMediaSeparated,
  isClipCompatibleWithTrack,
  addTrack,
  removeTrack,
} from '../core/timelineOps.js';

function formatRulerSec(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function mountTimelineView(container, store, transportActions) {
  container.innerHTML = `
    <div class="timeline-toolbar">
      <div class="tool-group">
        <button id="tool-select" class="btn btn-sm btn-active" title="選取與修剪模式 (快捷鍵 A)">
          ${Icons.cursor} 選取修剪 (A)
        </button>
        <button id="tool-blade" class="btn btn-sm" title="剃刀切割工具 — 點擊片段任意處切開 (快捷鍵 B)">
          ${Icons.blade} 剃刀切割 (B)
        </button>
        <div class="toolbar-divider"></div>
        <button id="btn-split-playhead" class="btn btn-sm" title="在目前紅色播放頭位置切開片段 (⌘+B)">
          ${Icons.split} 游標切開
        </button>
        <button id="btn-delete-clip" class="btn btn-sm" title="刪除選取片段 (Delete)">
          ${Icons.trash} 刪除
        </button>
        <button id="btn-ripple-delete" class="btn btn-sm" title="漣漪刪除並將後方片段自動往前補齊空隙 (⇧+Delete)">
          ${Icons.ripple} 漣漪刪除
        </button>
        <div class="toolbar-divider"></div>
        <button id="btn-add-video-track" class="btn btn-sm" title="新增一條影片畫面軌道">
          ${Icons.plus} 影片軌
        </button>
        <button id="btn-add-audio-track" class="btn btn-sm" title="新增一條音訊配樂軌道">
          ${Icons.plus} 音訊軌
        </button>
        <button id="btn-add-sub-track" class="btn btn-sm" title="新增一條字幕軌道">
          ${Icons.plus} 字幕軌
        </button>
      </div>

      <div class="tool-group">
        <button id="btn-snap-toggle" class="btn btn-sm btn-active" title="磁吸對齊相鄰片段與播放頭 (快捷鍵 N)">
          ${Icons.magnet} 磁吸
        </button>
        <button id="btn-undo" class="btn btn-sm" title="復原 (⌘+Z)" disabled>
          ${Icons.undo} 復原
        </button>
        <button id="btn-redo" class="btn btn-sm" title="重做 (⌘+⇧+Z)" disabled>
          ${Icons.redo} 重做
        </button>
        <div class="toolbar-divider"></div>
        <span style="font-size:11px;color:var(--text-muted);">縮放</span>
        <input id="rng-timeline-zoom" type="range" min="18" max="140" step="2" value="48" style="width:84px;" />
      </div>
    </div>

    <div id="timeline-workspace" class="timeline-workspace">
      <div class="track-headers-col">
        <div class="ruler-corner">
          <span>軌道 TRACKS</span>
        </div>
        <div style="flex:1;overflow:hidden;position:relative;">
          <div id="track-headers-list"></div>
        </div>
      </div>

      <div id="timeline-scroll-area" class="timeline-scroll-area">
        <div id="timeline-canvas-inner" class="timeline-canvas-inner">
          <div id="timeline-ruler" class="timeline-ruler"></div>
          <div id="track-lanes-list"></div>
          <div id="blade-guide-line" class="blade-guide-line"></div>
          <div id="playhead-line" class="playhead-line">
            <div class="playhead-cap"></div>
          </div>
        </div>
      </div>
    </div>
  `;

  const workspaceEl = container.querySelector('#timeline-workspace');
  const headersListEl = container.querySelector('#track-headers-list');
  const scrollAreaEl = container.querySelector('#timeline-scroll-area');
  const innerEl = container.querySelector('#timeline-canvas-inner');
  const rulerEl = container.querySelector('#timeline-ruler');
  const lanesListEl = container.querySelector('#track-lanes-list');
  const playheadEl = container.querySelector('#playhead-line');
  const bladeGuideEl = container.querySelector('#blade-guide-line');

  const btnSelect = container.querySelector('#tool-select');
  const btnBlade = container.querySelector('#tool-blade');
  const btnSplitNow = container.querySelector('#btn-split-playhead');
  const btnDelete = container.querySelector('#btn-delete-clip');
  const btnRipple = container.querySelector('#btn-ripple-delete');
  const btnAddVideoTr = container.querySelector('#btn-add-video-track');
  const btnAddAudioTr = container.querySelector('#btn-add-audio-track');
  const btnAddSubTr = container.querySelector('#btn-add-sub-track');
  const btnSnap = container.querySelector('#btn-snap-toggle');
  const btnUndo = container.querySelector('#btn-undo');
  const btnRedo = container.querySelector('#btn-redo');
  const rngZoom = container.querySelector('#rng-timeline-zoom');

  // Keep left track headers vertically scrolled in lockstep with track lanes
  scrollAreaEl.addEventListener('scroll', () => {
    headersListEl.style.transform = `translateY(${-scrollAreaEl.scrollTop}px)`;
  });

  function clientXToTimelineSec(clientX) {
    const rect = innerEl.getBoundingClientRect();
    const px = Math.max(0, clientX - rect.left);
    const pxPerSec = store.getState().ui.zoomPxPerSec || 48;
    return px / pxPerSec;
  }

  btnSelect.addEventListener('click', () => store.updateUI({ activeTool: 'select' }));
  btnBlade.addEventListener('click', () => store.updateUI({ activeTool: 'blade' }));
  btnSnap.addEventListener('click', () => {
    const cur = store.getState().ui.snapEnabled;
    store.updateUI({
      snapEnabled: !cur,
      statusMessage: !cur ? '已開啟磁吸對齊' : '已關閉磁吸對齊',
    });
  });

  btnAddVideoTr.addEventListener('click', () => {
    store.commitTimeline((draft) => {
      draft.tracks = addTrack(draft.tracks, 'video');
    }, '已新增一條影片軌道');
  });
  btnAddAudioTr.addEventListener('click', () => {
    store.commitTimeline((draft) => {
      draft.tracks = addTrack(draft.tracks, 'audio');
    }, '已新增一條音訊軌道');
  });
  btnAddSubTr.addEventListener('click', () => {
    store.commitTimeline((draft) => {
      draft.tracks = addTrack(draft.tracks, 'subtitle');
    }, '已新增一條字幕軌道');
  });

  btnSplitNow.addEventListener('click', () => transportActions.splitAtPlayhead());
  btnDelete.addEventListener('click', () => transportActions.deleteSelected(false));
  btnRipple.addEventListener('click', () => transportActions.deleteSelected(true));
  btnUndo.addEventListener('click', () => store.undo());
  btnRedo.addEventListener('click', () => store.redo());

  rngZoom.addEventListener('input', () => {
    store.updateUI({ zoomPxPerSec: Number(rngZoom.value) });
  });

  // Ruler scrubbing
  let scrubbingRuler = false;
  rulerEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    scrubbingRuler = true;
    rulerEl.setPointerCapture(e.pointerId);
    transportActions.seekTo(clientXToTimelineSec(e.clientX));
  });
  rulerEl.addEventListener('pointermove', (e) => {
    if (!scrubbingRuler) return;
    transportActions.seekTo(clientXToTimelineSec(e.clientX));
  });
  const stopRulerScrub = () => {
    scrubbingRuler = false;
  };
  rulerEl.addEventListener('pointerup', stopRulerScrub);
  rulerEl.addEventListener('pointercancel', stopRulerScrub);

  innerEl.addEventListener('pointermove', (e) => {
    const { ui } = store.getState();
    if (ui.activeTool !== 'blade') {
      bladeGuideEl.style.display = 'none';
      return;
    }
    const rect = innerEl.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left);
    bladeGuideEl.style.display = 'block';
    bladeGuideEl.style.transform = `translateX(${x}px)`;
  });
  innerEl.addEventListener('pointerleave', () => {
    bladeGuideEl.style.display = 'none';
  });

  lanesListEl.addEventListener('pointerdown', (e) => {
    if (e.target.classList.contains('track-lane')) {
      store.updateUI({ selectedClipId: null });
      transportActions.seekTo(clientXToTimelineSec(e.clientX));
    }
  });

  function attachClipInteractions(clipEl, clip, trackLocked) {
    clipEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (trackLocked) {
        store.updateUI({ statusMessage: '此軌道已鎖定，請先解鎖再編輯' });
        return;
      }

      const state = store.getState();
      const pxPerSec = state.ui.zoomPxPerSec || 48;

      if (state.ui.activeTool === 'blade') {
        let cutTime = clientXToTimelineSec(e.clientX);
        if (state.ui.snapEnabled) {
          const snapped = findSnapTime(state.timeline.clips, cutTime, state.ui.playhead, {
            thresholdSeconds: 8 / pxPerSec,
          });
          if (snapped.snapped) cutTime = snapped.time;
        }

        let newSelected = clip.id;
        store.commitTimeline((draft) => {
          const res = splitClipAtTime(draft.clips, clip.id, cutTime);
          if (res.split) {
            draft.clips = res.clips;
            newSelected = res.newClipIds[1];
          }
        }, '已使用剃刀切開片段');
        store.updateUI({ selectedClipId: newSelected });
        return;
      }

      store.updateUI({ selectedClipId: clip.id });

      const handleEl = e.target.closest('.trim-handle');
      const mode = handleEl
        ? handleEl.classList.contains('left')
          ? 'trim-left'
          : 'trim-right'
        : 'move';

      e.preventDefault();
      clipEl.setPointerCapture(e.pointerId);
      store.recordDragStart();

      const media = state.mediaPool.find((m) => m.id === clip.mediaId);
      const maxSourceDur =
        clip.type === 'video' || clip.type === 'audio' ? media?.duration ?? Infinity : Infinity;

      const startX = e.clientX;
      const origStart = clip.startTime;
      const origEnd = clip.startTime + clip.duration;
      const origDuration = clip.duration;

      const onMove = (ev) => {
        const curState = store.getState();
        const curPx = curState.ui.zoomPxPerSec || 48;
        const deltaSec = (ev.clientX - startX) / curPx;
        const snapThresh = 9 / curPx;

        if (mode === 'move') {
          let candidateStart = Math.max(0, origStart + deltaSec);
          if (curState.ui.snapEnabled) {
            const snapLeft = findSnapTime(
              curState.timeline.clips,
              candidateStart,
              curState.ui.playhead,
              { excludeClipId: clip.id, thresholdSeconds: snapThresh }
            );
            if (snapLeft.snapped) {
              candidateStart = snapLeft.time;
            } else {
              const snapRight = findSnapTime(
                curState.timeline.clips,
                candidateStart + origDuration,
                curState.ui.playhead,
                { excludeClipId: clip.id, thresholdSeconds: snapThresh }
              );
              if (snapRight.snapped) {
                candidateStart = Math.max(0, snapRight.time - origDuration);
              }
            }
          }

          const hitEls = document.elementsFromPoint(ev.clientX, ev.clientY);
          const hoveredLane = hitEls.find((el) => el.classList?.contains('track-lane'));
          const targetTrackId = hoveredLane?.dataset?.trackId || null;

          store.mutateTimelineLive((draft) => {
            draft.clips = moveClip(
              draft.clips,
              clip.id,
              candidateStart,
              targetTrackId,
              draft.tracks
            );
          });
        } else if (mode === 'trim-left') {
          let targetLeft = origStart + deltaSec;
          if (curState.ui.snapEnabled) {
            const s = findSnapTime(
              curState.timeline.clips,
              targetLeft,
              curState.ui.playhead,
              { excludeClipId: clip.id, thresholdSeconds: snapThresh }
            );
            if (s.snapped) targetLeft = s.time;
          }
          store.mutateTimelineLive((draft) => {
            draft.clips = trimClipEdge(draft.clips, clip.id, 'left', targetLeft, maxSourceDur);
          });
        } else if (mode === 'trim-right') {
          let targetRight = origEnd + deltaSec;
          if (curState.ui.snapEnabled) {
            const s = findSnapTime(
              curState.timeline.clips,
              targetRight,
              curState.ui.playhead,
              { excludeClipId: clip.id, thresholdSeconds: snapThresh }
            );
            if (s.snapped) targetRight = s.time;
          }
          store.mutateTimelineLive((draft) => {
            draft.clips = trimClipEdge(draft.clips, clip.id, 'right', targetRight, maxSourceDur);
          });
        }
      };

      const onUp = () => {
        clipEl.removeEventListener('pointermove', onMove);
        clipEl.removeEventListener('pointerup', onUp);
        clipEl.removeEventListener('pointercancel', onUp);
        store.updateUI((prev) => ({
          statusMessage: mode === 'move' ? '已移動片段位置（相鄰轉場已自動呼應）' : '已修剪片段長度',
          seekGeneration: (prev.seekGeneration || 0) + 1,
        }));
      };

      clipEl.addEventListener('pointermove', onMove);
      clipEl.addEventListener('pointerup', onUp);
      clipEl.addEventListener('pointercancel', onUp);
    });
  }

  function renderRuler(totalWidthPx, pxPerSec) {
    rulerEl.innerHTML = '';
    const stepSec = pxPerSec >= 90 ? 1 : pxPerSec >= 42 ? 2 : pxPerSec >= 24 ? 5 : 10;
    const maxSec = Math.ceil(totalWidthPx / pxPerSec);

    const frag = document.createDocumentFragment();
    for (let s = 0; s <= maxSec; s += stepSec) {
      const tick = document.createElement('div');
      tick.className = 'ruler-tick';
      tick.style.left = `${s * pxPerSec}px`;
      tick.textContent = formatRulerSec(s);
      frag.appendChild(tick);

      const halfX = (s + stepSec / 2) * pxPerSec;
      if (halfX < totalWidthPx) {
        const sub = document.createElement('div');
        sub.className = 'ruler-subtick';
        sub.style.left = `${halfX}px`;
        frag.appendChild(sub);
      }
    }
    rulerEl.appendChild(frag);
  }

  function renderPlayheadOnly(state) {
    const pxPerSec = state.ui.zoomPxPerSec || 48;
    const x = Math.max(0, (state.ui.playhead || 0) * pxPerSec);
    playheadEl.style.transform = `translateX(${x}px)`;
  }

  function renderFullTimeline(state) {
    const { timeline, mediaPool, ui, duration } = state;
    const pxPerSec = ui.zoomPxPerSec || 48;

    btnSelect.classList.toggle('btn-active', ui.activeTool === 'select');
    btnBlade.classList.toggle('btn-active', ui.activeTool === 'blade');
    btnSnap.classList.toggle('btn-active', ui.snapEnabled);
    workspaceEl.classList.toggle('blade-mode', ui.activeTool === 'blade');
    btnUndo.disabled = !state.canUndo;
    btnRedo.disabled = !state.canRedo;
    btnDelete.disabled = !ui.selectedClipId;
    btnRipple.disabled = !ui.selectedClipId;

    const minSpanSec = Math.max(30, duration + 12);
    const viewportW = scrollAreaEl.clientWidth || 900;
    const totalWidthPx = Math.max(viewportW, Math.ceil(minSpanSec * pxPerSec));
    innerEl.style.width = `${totalWidthPx}px`;

    renderRuler(totalWidthPx, pxPerSec);

    const canDeleteTrack = timeline.tracks.length > 1;
    headersListEl.innerHTML = '';
    for (const track of timeline.tracks) {
      const h = document.createElement('div');
      h.className = 'track-header-item';
      h.innerHTML = `
        <div class="track-label" title="${track.name}">
          <span class="track-pip ${track.type}"></span>
          <span>${track.name}</span>
        </div>
        <div class="track-toggles">
          <button class="track-toggle-btn btn-mute ${track.muted ? 'active' : ''}" title="${
            track.type === 'audio' ? '軌道靜音' : '隱藏此軌'
          }">M</button>
          <button class="track-toggle-btn btn-lock ${track.locked ? 'active' : ''}" title="鎖定軌道防止誤觸">L</button>
          <button class="track-toggle-btn btn-del-track" ${
            canDeleteTrack ? '' : 'disabled'
          } title="刪除此軌道（可按 ⌘+Z 復原）">✕</button>
        </div>
      `;

      h.querySelector('.btn-mute').addEventListener('click', () => {
        store.commitTimeline((draft) => {
          const t = draft.tracks.find((item) => item.id === track.id);
          if (t) t.muted = !t.muted;
        }, `已切換 ${track.name} 顯示/靜音狀態`);
      });

      h.querySelector('.btn-lock').addEventListener('click', () => {
        store.commitTimeline((draft) => {
          const t = draft.tracks.find((item) => item.id === track.id);
          if (t) t.locked = !t.locked;
        }, `已切換 ${track.name} 鎖定狀態`);
      });

      h.querySelector('.btn-del-track').addEventListener('click', () => {
        if (track.locked) {
          store.updateUI({ statusMessage: '請先解除鎖定 (L) 再刪除此軌道' });
          return;
        }
        store.commitTimeline((draft) => {
          const res = removeTrack(draft.tracks, draft.clips, track.id);
          if (res.removed) {
            draft.tracks = res.tracks;
            draft.clips = res.clips;
          }
        }, `已刪除軌道「${track.name}」（可按 ⌘+Z 復原）`);
      });

      headersListEl.appendChild(h);
    }
    headersListEl.style.transform = `translateY(${-scrollAreaEl.scrollTop}px)`;

    const mediaMap = new Map(mediaPool.map((m) => [m.id, m]));
    lanesListEl.innerHTML = '';

    for (const track of timeline.tracks) {
      const lane = document.createElement('div');
      lane.className = `track-lane ${track.muted ? 'muted-lane' : ''}`;
      lane.dataset.trackId = track.id;

      lane.addEventListener('dragover', (e) => {
        e.preventDefault();
        lane.classList.add('drag-hover');
      });
      lane.addEventListener('dragleave', () => lane.classList.remove('drag-hover'));
      lane.addEventListener('drop', (e) => {
        e.preventDefault();
        lane.classList.remove('drag-hover');
        if (track.locked) {
          store.updateUI({ statusMessage: '此軌道已鎖定' });
          return;
        }
        const mediaId = e.dataTransfer?.getData('application/x-litecut-media');
        if (!mediaId) return;
        const media = store.getState().mediaPool.find((m) => m.id === mediaId);
        if (!media) return;

        if (media.type !== 'video' && !isClipCompatibleWithTrack(media.type, track.type)) {
          store.updateUI({
            statusMessage: `請將${media.type === 'audio' ? '音訊拖入音訊軌' : '圖片拖入影片軌'}`,
          });
          return;
        }

        let dropSec = clientXToTimelineSec(e.clientX);
        if (store.getState().ui.snapEnabled) {
          const s = findSnapTime(
            store.getState().timeline.clips,
            dropSec,
            store.getState().ui.playhead,
            { thresholdSeconds: 10 / pxPerSec }
          );
          if (s.snapped) dropSec = s.time;
        }

        let createdPrimaryId = null;
        store.commitTimeline(
          (draft) => {
            const res = insertMediaSeparated({
              tracks: draft.tracks,
              clips: draft.clips,
              media,
              preferredTrackId: track.type === 'video' ? track.id : null,
              startTime: dropSec,
            });
            draft.tracks = res.tracks;
            draft.clips = res.clips;
            createdPrimaryId = res.primaryClipId;
          },
          media.type === 'video'
            ? `已將「${media.name}」自動分離放入影片軌與音訊軌`
            : `已將「${media.name}」放上 ${track.name}`
        );

        store.updateUI((prev) => ({
          selectedClipId: createdPrimaryId,
          seekGeneration: (prev.seekGeneration || 0) + 1,
        }));
      });

      const trackClips = timeline.clips.filter((c) => c.trackId === track.id);
      for (const clip of trackClips) {
        const clipEl = document.createElement('div');
        const isSelected = ui.selectedClipId === clip.id;
        clipEl.className = `timeline-clip type-${clip.type} ${isSelected ? 'selected' : ''}`;
        clipEl.dataset.clipId = clip.id;

        const leftPx = clip.startTime * pxPerSec;
        const widthPx = Math.max(14, clip.duration * pxPerSec);
        clipEl.style.left = `${leftPx}px`;
        clipEl.style.width = `${widthPx}px`;

        const media = mediaMap.get(clip.mediaId);
        const peaks = media?.peaks || [];
        const barCount = Math.min(44, Math.max(8, Math.floor(widthPx / 6)));

        let waveHtml = '';
        if (clip.type === 'audio' && peaks.length > 0) {
          const bars = [];
          for (let i = 0; i < barCount; i++) {
            const pIdx = Math.min(peaks.length - 1, Math.floor((i / barCount) * peaks.length));
            const hPct = Math.round(Math.max(12, peaks[pIdx] * 100 * (clip.muted ? 0.15 : 1)));
            bars.push(`<span class="wave-bar" style="height:${hPct}%"></span>`);
          }
          waveHtml = `<div class="clip-wave-row">${bars.join('')}</div>`;
        } else if (clip.type === 'subtitle') {
          waveHtml = `<div class="clip-wave-row" style="align-items:center;font-size:10px;color:rgba(255,255,255,0.85);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${(
            clip.subtitleStyle?.text || ''
          ).replace(/</g, '&lt;')}</div>`;
        } else {
          waveHtml = `<div class="clip-wave-row" style="align-items:center;font-size:9.5px;color:rgba(255,255,255,0.62);">畫面片段</div>`;
        }

        const tInType = clip.transitionIn?.type || 'none';
        const tOutType = clip.transitionOut?.type || 'none';
        const tInW =
          tInType !== 'none'
            ? Math.min(widthPx * 0.48, Math.max(16, (clip.transitionIn.duration || 0) * pxPerSec))
            : 0;
        const tOutW =
          tOutType !== 'none'
            ? Math.min(widthPx * 0.48, Math.max(16, (clip.transitionOut.duration || 0) * pxPerSec))
            : 0;

        const tInLabel = tInW >= 22 ? getTransitionShortLabel(tInType) : '';
        const tOutLabel = tOutW >= 22 ? getTransitionShortLabel(tOutType) : '';

        clipEl.innerHTML = `
          ${tInW > 2 ? `<div class="clip-transition-tag in" style="width:${tInW}px">${tInLabel}</div>` : ''}
          ${tOutW > 2 ? `<div class="clip-transition-tag out" style="width:${tOutW}px">${tOutLabel}</div>` : ''}
          <div class="trim-handle left" title="拖曳修剪片頭入點"></div>
          <div class="clip-header">${clip.muted ? '🔇 ' : ''}${clip.name.replace(/</g, '&lt;')}</div>
          ${waveHtml}
          <div class="trim-handle right" title="拖曳修剪片尾出點"></div>
        `;

        attachClipInteractions(clipEl, clip, track.locked);
        lane.appendChild(clipEl);
      }

      lanesListEl.appendChild(lane);
    }

    renderPlayheadOnly(state);
  }

  store.subscribe((state, reason) => {
    if (reason === 'playhead') {
      renderPlayheadOnly(state);
    } else {
      renderFullTimeline(state);
    }
  });

  renderFullTimeline(store.getState());
}
