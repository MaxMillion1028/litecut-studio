import { Icons } from './icons.js';
import { formatTimecode } from '../core/timelineOps.js';

export function mountMonitorView(container, store, compositor, transportActions) {
  container.innerHTML = `
    <div class="panel-header">
      <span class="panel-title">節目監視器 PROGRAM VIEWER (16:9)</span>
      <div style="display:flex;align-items:center;gap:6px;">
        <button id="btn-preview-quality" class="btn btn-sm btn-active" title="540p 半解析度預覽可大幅降低舊款與 8GB MacBook Pro 記憶體負擔（不影響最終 1080p 輸出畫質）">
          預覽：540p 省電順暢
        </button>
      </div>
    </div>
    <div class="monitor-body">
      <div class="canvas-stage">
        <div class="canvas-aspect-box">
          <canvas id="preview-canvas" width="960" height="540"></canvas>
        </div>
      </div>
      <div class="monitor-transport">
        <div id="timecode-current" class="timecode-display">00:00:00:00</div>
        <div class="transport-controls">
          <button id="btn-skip-start" class="btn btn-sm btn-icon" title="跳至開頭 (Home)">${Icons.skipStart}</button>
          <button id="btn-step-back" class="btn btn-sm btn-icon" title="上一幀 (←)">${Icons.stepBack}</button>
          <button id="btn-play-toggle" class="btn btn-sm" style="min-width:68px;" title="播放 / 暫停 (Space)">
            ${Icons.play} 播放
          </button>
          <button id="btn-step-fwd" class="btn btn-sm btn-icon" title="下一幀 (→)">${Icons.stepFwd}</button>
          <button id="btn-skip-end" class="btn btn-sm btn-icon" title="跳至結尾 (End)">${Icons.skipEnd}</button>
        </div>
        <div id="timecode-duration" class="timecode-total">總長 00:00:00:00</div>
      </div>
    </div>
  `;

  const canvas = container.querySelector('#preview-canvas');
  const btnQuality = container.querySelector('#btn-preview-quality');
  const tcCurrent = container.querySelector('#timecode-current');
  const tcDuration = container.querySelector('#timecode-duration');
  const btnPlay = container.querySelector('#btn-play-toggle');

  btnQuality.addEventListener('click', () => {
    const { timeline } = store.getState();
    const nextScale = timeline.settings.previewScale === 0.5 ? 1.0 : 0.5;
    store.commitTimeline((draft) => {
      draft.settings.previewScale = nextScale;
    }, nextScale === 0.5 ? '已切換為 540p 省電順暢預覽' : '已切換為 1080p 原畫預覽');
  });

  container.querySelector('#btn-skip-start').addEventListener('click', () => transportActions.seekTo(0));
  container.querySelector('#btn-skip-end').addEventListener('click', () => {
    transportActions.seekTo(store.getState().duration);
  });
  container.querySelector('#btn-step-back').addEventListener('click', () => transportActions.stepFrames(-1));
  container.querySelector('#btn-step-fwd').addEventListener('click', () => transportActions.stepFrames(1));
  btnPlay.addEventListener('click', () => transportActions.togglePlay());

  // Direct mouse dragging of subtitles right on the 16:9 preview monitor!
  let dragSubState = null;

  canvas.addEventListener('pointerdown', (e) => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const normX = (e.clientX - rect.left) / rect.width;
    const normY = (e.clientY - rect.top) / rect.height;

    const hitId = compositor.hitTestSubtitle(normX, normY);
    if (!hitId) return;

    const clip = store.getState().timeline.clips.find((c) => c.id === hitId);
    if (!clip || clip.type !== 'subtitle') return;

    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    store.updateUI({ selectedClipId: hitId });
    store.recordDragStart();

    dragSubState = {
      pointerId: e.pointerId,
      clipId: hitId,
      startNormX: normX,
      startNormY: normY,
      origX: clip.subtitleStyle?.x ?? 0.5,
      origY: clip.subtitleStyle?.y ?? 0.86,
    };
  });

  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const normX = (e.clientX - rect.left) / rect.width;
    const normY = (e.clientY - rect.top) / rect.height;

    if (!dragSubState) {
      const hovered = compositor.hitTestSubtitle(normX, normY);
      canvas.style.cursor = hovered ? 'move' : 'default';
      return;
    }

    const dx = normX - dragSubState.startNormX;
    const dy = normY - dragSubState.startNormY;
    const nextX = Number(Math.max(0.08, Math.min(0.92, dragSubState.origX + dx)).toFixed(3));
    const nextY = Number(Math.max(0.08, Math.min(0.94, dragSubState.origY + dy)).toFixed(3));

    store.mutateTimelineLive((draft) => {
      const c = draft.clips.find((item) => item.id === dragSubState.clipId);
      if (c && c.subtitleStyle) {
        c.subtitleStyle.x = nextX;
        c.subtitleStyle.y = nextY;
      }
    });
  });

  const endSubDrag = () => {
    if (!dragSubState) return;
    dragSubState = null;
    store.updateUI({ statusMessage: '已更新字幕位置' });
  };
  canvas.addEventListener('pointerup', endSubDrag);
  canvas.addEventListener('pointercancel', endSubDrag);

  let lastPlaying = false;
  let lastScale = 0.5;

  function updateMonitorChrome(state) {
    const scale = state.timeline.settings.previewScale || 0.5;
    if (scale !== lastScale) {
      lastScale = scale;
      canvas.width = scale === 1.0 ? 1920 : 960;
      canvas.height = scale === 1.0 ? 1080 : 540;
      btnQuality.textContent = scale === 1.0 ? '預覽：1080p 原畫清晰' : '預覽：540p 省電順暢';
      btnQuality.classList.toggle('btn-active', scale === 0.5);
    }

    const fps = state.timeline.settings.fps || 30;
    tcCurrent.textContent = formatTimecode(state.ui.playhead, fps);
    tcDuration.textContent = `總長 ${formatTimecode(state.duration, fps)}`;

    if (state.ui.isPlaying !== lastPlaying) {
      lastPlaying = state.ui.isPlaying;
      btnPlay.innerHTML = lastPlaying
        ? `${Icons.pause} 暫停`
        : `${Icons.play} 播放`;
    }
  }

  store.subscribe(updateMonitorChrome);
  updateMonitorChrome(store.getState());

  return { canvas };
}
