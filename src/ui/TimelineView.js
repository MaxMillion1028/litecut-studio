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
        <button id="tool-select" class="btn btn-sm btn-active" title="選取、跨軌道拖曳與拉長拉短修剪模式 (快捷鍵 A)">
          ${Icons.cursor} 選取修剪 (A)
        </button>
        <button id="tool-blade" class="btn btn-sm" title="剃刀切割工具 — 點擊片段任意處自由裁剪切開 (快捷鍵 B)">
          ${Icons.blade} 剃刀裁剪 (B)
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

  let activeDragInfo = null; // Tracks live drag session across DOM re-renders!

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

  // Ruler scrubbing via window pointer events
  let scrubbingRuler = false;
  rulerEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    scrubbingRuler = true;
    transportActions.seekTo(clientXToTimelineSec(e.clientX));
  });
  window.addEventListener('pointermove', (e) => {
    if (!scrubbingRuler) return;
    transportActions.seekTo(clientXToTimelineSec(e.clientX));
  });
  window.addEventListener('pointerup', () => {
    scrubbingRuler = false;
  });
  window.addEventListener('pointercancel', () => {
    scrubbingRuler = false;
  });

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

  /**
   * Finds which track lane corresponds to clientY by geometric bounding boxes,
   * working reliably even when pointer moves fast across tracks!
   */
  function resolveHoveredCompatibleTrackId(clientY, clipType, tracks) {
    const laneEls = lanesListEl.querySelectorAll('.track-lane');
    for (const laneEl of laneEls) {
      const r = laneEl.getBoundingClientRect();
      if (clientY >= r.top && clientY <= r.bottom) {
        const trId = laneEl.dataset.trackId;
        const tr = tracks.find((t) => t.id === trId);
        if (tr && !tr.locked && isClipCompatibleWithTrack(clipType, tr.type)) {
          return trId;
        }
        return null;
      }
    }
    return null;
  }

  // Global window pointermove / pointerup so DOM updates NEVER interrupt clip dragging or edge trimming!
  window.addEventListener('pointermove', (ev) => {
    if (!activeDragInfo) return;
    ev.preventDefault();

    const curState = store.getState();
    const curPx = curState.ui.zoomPxPerSec || 48;
    const deltaSec = (ev.clientX - activeDragInfo.startX) / curPx;
    const snapThresh = 9 / curPx;

    // Gentle horizontal auto-scroll when dragging near right/left viewport edge
    const scrollRect = scrollAreaEl.getBoundingClientRect();
    if (ev.clientX > scrollRect.right - 36) {
      scrollAreaEl.scrollLeft += 14;
    } else if (ev.clientX < scrollRect.left + 24 && scrollAreaEl.scrollLeft > 0) {
      scrollAreaEl.scrollLeft = Math.max(0, scrollAreaEl.scrollLeft - 14);
    }

    if (activeDragInfo.mode === 'move') {
      let candidateStart = Math.max(0, activeDragInfo.origStart + deltaSec);
      if (curState.ui.snapEnabled && !ev.altKey) {
        const snapLeft = findSnapTime(
          curState.timeline.clips,
          candidateStart,
          curState.ui.playhead,
          { excludeClipId: activeDragInfo.clipId, thresholdSeconds: snapThresh }
        );
        if (snapLeft.snapped) {
          candidateStart = snapLeft.time;
        } else {
          const snapRight = findSnapTime(
            curState.timeline.clips,
            candidateStart + activeDragInfo.origDuration,
            curState.ui.playhead,
            { excludeClipId: activeDragInfo.clipId, thresholdSeconds: snapThresh }
          );
          if (snapRight.snapped) {
            candidateStart = Math.max(0, snapRight.time - activeDragInfo.origDuration);
          }
        }
      }

      const hoveredTrackId = resolveHoveredCompatibleTrackId(
        ev.clientY,
        activeDragInfo.clipType,
        curState.timeline.tracks
      );
      if (hoveredTrackId) {
        activeDragInfo.hoveredTrackId = hoveredTrackId;
      }

      store.mutateTimelineLive((draft) => {
        draft.clips = moveClip(
          draft.clips,
          activeDragInfo.clipId,
          candidateStart,
          hoveredTrackId,
          draft.tracks
        );
      });
    } else if (activeDragInfo.mode === 'trim-left') {
      let targetLeft = activeDragInfo.origStart + deltaSec;
      if (curState.ui.snapEnabled && !ev.altKey) {
        const s = findSnapTime(
          curState.timeline.clips,
          targetLeft,
          curState.ui.playhead,
          { excludeClipId: activeDragInfo.clipId, thresholdSeconds: snapThresh }
        );
        if (s.snapped) targetLeft = s.time;
      }
      store.mutateTimelineLive((draft) => {
        draft.clips = trimClipEdge(
          draft.clips,
          activeDragInfo.clipId,
          'left',
          targetLeft,
          activeDragInfo.maxSourceDur
        );
      });
    } else if (activeDragInfo.mode === 'trim-right') {
      let targetRight = activeDragInfo.origEnd + deltaSec;
      if (curState.ui.snapEnabled && !ev.altKey) {
        const s = findSnapTime(
          curState.timeline.clips,
          targetRight,
          curState.ui.playhead,
          { excludeClipId: activeDragInfo.clipId, thresholdSeconds: snapThresh }
        );
        if (s.snapped) targetRight = s.time;
      }
      store.mutateTimelineLive((draft) => {
        draft.clips = trimClipEdge(
          draft.clips,
          activeDragInfo.clipId,
          'right',
          targetRight,
          activeDragInfo.maxSourceDur
        );
      });
    }
  });

  const finishGlobalClipDrag = () => {
    if (!activeDragInfo) return;
    const finishedMode = activeDragInfo.mode;
    const updatedClip = store
      .getState()
      .timeline.clips.find((c) => c.id === activeDragInfo.clipId);
    const destTrack = updatedClip
      ? store.getState().timeline.tracks.find((t) => t.id === updatedClip.trackId)
      : null;
    activeDragInfo = null;

    store.updateUI((prev) => ({
      statusMessage:
        finishedMode === 'move'
          ? `已移動片段至 ${destTrack?.name || '軌道'} (${updatedClip ? updatedClip.startTime.toFixed(2) + 's' : ''})`
          : `已自由調整片段長短 (${updatedClip ? updatedClip.duration.toFixed(2) + 's' : ''})`,
      seekGeneration: (prev.seekGeneration || 0) + 1,
    }));
  };

  window.addEventListener('pointerup', finishGlobalClipDrag);
  window.addEventListener('pointercancel', finishGlobalClipDrag);

  function attachClipInteractions(clipEl, clip, trackLocked) {
    clipEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (trackLocked) {
        store.updateUI({ statusMessage: '此軌道已鎖定，請先解鎖 (L) 再拖曳或修剪' });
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
        }, '已使用剃刀裁剪切開片段');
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
      store.recordDragStart();

      const media = state.mediaPool.find((m) => m.id === clip.mediaId);
      const maxSourceDur =
        clip.type === 'video' || clip.type === 'audio' ? media?.duration ?? Infinity : Infinity;

      activeDragInfo = {
        clipId: clip.id,
        clipType: clip.type,
        mode,
        startX: e.clientX,
        origStart: clip.startTime,
        origEnd: clip.startTime + clip.duration,
        origDuration: clip.duration,
        maxSourceDur,
        hoveredTrackId: clip.trackId,
      };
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

    const minSpanSec = Math.max(30, duration + 15);
    const viewportW = scrollAreaEl.clientWidth || 900;
    const totalWidthPx = Math.max(viewportW, Math.ceil(minSpanSec * pxPerSec));
    innerEl.style.width = `${totalWidthPx}px`;

    renderRuler(totalWidthPx, pxPerSec);

    const canDeleteTrack = timeline.tracks.length > 1;
    const anyAudioSolo = timeline.tracks.some((t) => t.type === 'audio' && Boolean(t.solo));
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
          ${
            track.type === 'audio'
              ? `<button class="track-toggle-btn btn-solo ${track.solo ? 'solo-active' : ''}" title="獨奏此音軌 (Solo) — 單獨試聽此軌，取消後恢復多軌同時播放">S</button>`
              : ''
          }
          <button class="track-toggle-btn btn-mute ${track.muted ? 'active' : ''}" title="${
            track.type === 'audio' ? '軌道靜音 (Mute)' : '隱藏此軌'
          }">M</button>
          <button class="track-toggle-btn btn-lock ${track.locked ? 'active' : ''}" title="鎖定軌道防止誤觸">L</button>
          <button class="track-toggle-btn btn-del-track" ${
            canDeleteTrack ? '' : 'disabled'
          } title="刪除此軌道（可按 ⌘+Z 復原）">✕</button>
        </div>
      `;

      const btnSolo = h.querySelector('.btn-solo');
      if (btnSolo) {
        btnSolo.addEventListener('click', () => {
          const nextSolo = !track.solo;
          store.commitTimeline(
            (draft) => {
              const t = draft.tracks.find((item) => item.id === track.id);
              if (t) t.solo = nextSolo;
            },
            nextSolo
              ? `已獨奏「${track.name}」（再次點擊 S 即可恢復所有音軌同時混音播放）`
              : `已恢復多音軌同時混音播放`
          );
        });
      }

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
      const isCompatibleWhileDragging =
        activeDragInfo &&
        activeDragInfo.mode === 'move' &&
        !track.locked &&
        isClipCompatibleWithTrack(activeDragInfo.clipType, track.type);
      const isHoveredTarget =
        isCompatibleWhileDragging && activeDragInfo.hoveredTrackId === track.id;
      const effMuted =
        track.muted || (track.type === 'audio' && anyAudioSolo && !track.solo);

      lane.className = [
        'track-lane',
        effMuted ? 'muted-lane' : '',
        isCompatibleWhileDragging ? 'compatible-lane' : '',
        isHoveredTarget ? 'drag-hover' : '',
      ]
        .filter(Boolean)
        .join(' ');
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
        let dropMsg = '';
        store.commitTimeline((draft) => {
          const res = insertMediaSeparated({
            tracks: draft.tracks,
            clips: draft.clips,
            media,
            preferredTrackId: track.id,
            startTime: dropSec,
            playheadTime: dropSec,
          });
          draft.tracks = res.tracks;
          draft.clips = res.clips;
          createdPrimaryId = res.primaryClipId;
          dropMsg =
            media.type === 'video'
              ? `已將「${media.name}」分離至 ${res.targetTrackName} 與 ${res.audioTrackName || '音訊軌'}`
              : `已將「${media.name}」放入 ${res.targetTrackName || track.name}（不會覆蓋既有音軌，可多軌同時播放）`;
        }, null);

        store.updateUI((prev) => ({
          selectedClipId: createdPrimaryId,
          statusMessage: dropMsg,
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
        const widthPx = Math.max(18, clip.duration * pxPerSec);
        clipEl.style.left = `${leftPx}px`;
        clipEl.style.width = `${widthPx}px`;

        const media = mediaMap.get(clip.mediaId);
        const peaks = media?.peaks || [];
        const barCount = Math.min(44, Math.max(8, Math.floor(widthPx / 6)));

        let waveHtml = '';
        if (clip.type === 'audio' && peaks.length > 0) {
          const volScale = Math.min(1.25, Math.max(0.18, clip.volume ?? 1));
          const bars = [];
          for (let i = 0; i < barCount; i++) {
            const pIdx = Math.min(peaks.length - 1, Math.floor((i / barCount) * peaks.length));
            const hPct = Math.round(
              Math.min(100, Math.max(10, peaks[pIdx] * 100 * (clip.muted ? 0.15 : volScale)))
            );
            bars.push(`<span class="wave-bar" style="height:${hPct}%"></span>`);
          }
          waveHtml = `<div class="clip-wave-row">${bars.join('')}</div>`;
        } else if (clip.type === 'subtitle') {
          waveHtml = `<div class="clip-wave-row" style="align-items:center;font-size:10px;color:rgba(255,255,255,0.85);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${(
            clip.subtitleStyle?.text || ''
          ).replace(/</g, '&lt;')}</div>`;
        } else {
          waveHtml = `<div class="clip-wave-row" style="align-items:center;font-size:9.5px;color:rgba(255,255,255,0.62);">畫面片段 (${clip.duration.toFixed(1)}s)</div>`;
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
        const volBadge =
          clip.type === 'audio' && !clip.muted
            ? `<span style="margin-left:auto;font-family:var(--font-mono);font-size:9.5px;opacity:0.86;">${Math.round((clip.volume ?? 1) * 100)}%</span>`
            : '';

        clipEl.innerHTML = `
          ${tInW > 2 ? `<div class="clip-transition-tag in" style="width:${tInW}px">${tInLabel}</div>` : ''}
          ${tOutW > 2 ? `<div class="clip-transition-tag out" style="width:${tOutW}px">${tOutLabel}</div>` : ''}
          <div class="trim-handle left" title="拖曳左緣自由裁剪起點與長短"></div>
          <div class="clip-header"><span>${clip.muted ? '🔇 ' : ''}${clip.name.replace(/</g, '&lt;')}</span>${volBadge}</div>
          ${waveHtml}
          <div class="trim-handle right" title="拖曳右緣自由拉長或縮短片段"></div>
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
