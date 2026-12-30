import { Icons } from './ui/icons.js';
import { createProjectStore } from './core/projectStore.js';
import { createBackupManager } from './core/backupManager.js';
import { splitClipAtTime, deleteClip } from './core/timelineOps.js';
import { createCompositor } from './engine/compositor.js';
import { createAudioEngine } from './engine/audioEngine.js';
import { mountMediaPoolView } from './ui/MediaPoolView.js';
import { mountMonitorView } from './ui/MonitorView.js';
import { mountInspectorView } from './ui/InspectorView.js';
import { mountTimelineView } from './ui/TimelineView.js';
import { mountExportModalView } from './ui/ExportModalView.js';
import { mountProjectSetupModalView } from './ui/ProjectSetupModalView.js';

function bootstrapApp() {
  const appRoot = document.getElementById('app');
  const store = createProjectStore();
  const backupManager = createBackupManager(store);
  const compositor = createCompositor();
  const audioEngine = createAudioEngine();

  appRoot.innerHTML = `
    <header class="topbar">
      <div class="topbar-brand">
        <span class="brand-mark" aria-hidden="true">${Icons.logo}</span>
        <h1 class="topbar-title">LiteCut Studio</h1>
        <input
          id="inp-project-name"
          class="project-name-input"
          type="text"
          value="未命名 YouTube 專案"
          aria-label="專案名稱"
        />
      </div>

      <div class="topbar-center">
        <div class="status-badge" title="即時狀態列">
          <span class="status-dot"></span>
          <span id="topbar-status-text">請先完成專案與自動備份設定</span>
        </div>
      </div>

      <div class="topbar-actions">
        <button id="btn-backup-now" class="btn btn-sm" title="立即將目前進度備份至綁定的本機檔案 (⌘+S) • 系統亦每 15 分鐘自動備份">
          自動備份：<span id="backup-time-pill">未綁定</span>
        </button>
        <button id="btn-reset-project" class="btn btn-sm btn-subtle" title="切換或建立新專案與備份檔">
          新專案
        </button>
        <button id="btn-open-export" class="btn btn-deliver" title="輸出 YouTube 1080p / 720p MP4 影片">
          ${Icons.youtube} 輸出 YouTube 影片
        </button>
      </div>
    </header>

    <main class="upper-workspace">
      <section id="pane-media-pool" class="panel" aria-label="媒體池"></section>
      <section id="pane-monitor" class="panel" aria-label="節目預覽監視器"></section>
      <aside id="pane-inspector" class="panel" aria-label="屬性檢查器"></aside>
    </main>

    <section id="pane-timeline" class="timeline-panel" aria-label="多軌剪接時間軸"></section>
  `;

  let rafId = null;
  let lastFrameWall = 0;
  let lastCanvasPaintWall = 0;
  let currentlyInTransition = false;

  function renderCurrentFrame(forcePaint = true) {
    const state = store.getState();
    const now = performance.now();

    // Boost canvas blits to full 60fps during transitions so push/wipe/iris/zoom motion glides smoothly,
    // while pacing steady normal clips at ~30fps to save M1 Retina GPU bandwidth!
    if (
      !state.ui.isPlaying ||
      forcePaint ||
      currentlyInTransition ||
      now - lastCanvasPaintWall >= 30
    ) {
      lastCanvasPaintWall = now;
      const res = compositor.renderPreviewFrame(
        monitor.canvas,
        state.timeline,
        state.mediaPool,
        state.ui.playhead,
        state.ui.isPlaying,
        state.ui.selectedClipId,
        state.ui.seekGeneration || 0
      );
      currentlyInTransition = Boolean(res?.inTransition);
    }

    audioEngine.syncPreviewAudio(
      state.timeline,
      state.mediaPool,
      state.ui.playhead,
      state.ui.isPlaying,
      compositor,
      state.ui.seekGeneration || 0
    );
  }

  function stopPlayback() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    currentlyInTransition = false;
    compositor.pauseAll();
    audioEngine.pauseAll(compositor.getAllVideoSlots());
    if (store.getState().ui.isPlaying) {
      store.updateUI({ isPlaying: false });
    }
  }

  function playbackTick(now) {
    const state = store.getState();
    if (!state.ui.isPlaying) return;

    let dt = Math.min(0.06, Math.max(0, (now - lastFrameWall) / 1000));
    lastFrameWall = now;

    // Only wait for buffering when NOT inside a transition and ALL active decoders are still cold-loading (< readyState 2)
    const activeVSlots = compositor.getActiveVideoSlots();
    if (
      !currentlyInTransition &&
      activeVSlots.length > 0 &&
      activeVSlots.every((s) => s.el.readyState > 0 && s.el.readyState < 2)
    ) {
      dt = 0;
    }

    const endDur = Math.max(0.1, state.duration);
    const nextTime = state.ui.playhead + dt;

    if (nextTime >= endDur) {
      store.updateUI({ playhead: endDur, isPlaying: false }, 'playhead');
      compositor.pauseAll();
      audioEngine.pauseAll(compositor.getAllVideoSlots());
      renderCurrentFrame(true);
      return;
    }

    store.updateUI({ playhead: nextTime }, 'playhead');
    renderCurrentFrame(false);
    rafId = requestAnimationFrame(playbackTick);
  }

  const transportActions = {
    seekTo(timeSec) {
      const clamped = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
      store.updateUI(
        (prev) => ({
          playhead: clamped,
          seekGeneration: (prev.seekGeneration || 0) + 1,
        }),
        'playhead'
      );
      renderCurrentFrame(true);
    },

    togglePlay() {
      const state = store.getState();
      if (!state.ui.projectInitialized || state.ui.exportModalOpen) return;

      if (state.ui.isPlaying) {
        stopPlayback();
        renderCurrentFrame(true);
        return;
      }

      if (state.duration <= 0.05) {
        store.updateUI({ statusMessage: '請先匯入素材或點選「範例試剪」再播放' });
        return;
      }

      audioEngine.ensureLiveContext();
      const restartAtZero = state.ui.playhead >= state.duration - 0.04;
      store.updateUI((prev) => ({
        playhead: restartAtZero ? 0 : prev.playhead,
        isPlaying: true,
        seekGeneration: (prev.seekGeneration || 0) + 1,
      }));
      lastFrameWall = performance.now();
      renderCurrentFrame(true);
      rafId = requestAnimationFrame(playbackTick);
    },

    stepFrames(deltaFrames) {
      stopPlayback();
      const state = store.getState();
      const fps = state.timeline.settings.fps || 30;
      const next = Math.max(0, state.ui.playhead + deltaFrames / fps);
      store.updateUI(
        (prev) => ({
          playhead: next,
          seekGeneration: (prev.seekGeneration || 0) + 1,
        }),
        'playhead'
      );
      renderCurrentFrame(true);
    },

    splitAtPlayhead() {
      const state = store.getState();
      const t = state.ui.playhead;
      const lockedTrackIds = new Set(
        state.timeline.tracks.filter((tr) => tr.locked).map((tr) => tr.id)
      );

      const selected = state.timeline.clips.find((c) => c.id === state.ui.selectedClipId);
      const targets =
        selected &&
        !lockedTrackIds.has(selected.trackId) &&
        t > selected.startTime + 0.15 &&
        t < selected.startTime + selected.duration - 0.15
          ? [selected.id]
          : state.timeline.clips
              .filter(
                (c) =>
                  !lockedTrackIds.has(c.trackId) &&
                  t > c.startTime + 0.15 &&
                  t < c.startTime + c.duration - 0.15
              )
              .map((c) => c.id);

      if (targets.length === 0) {
        store.updateUI({ statusMessage: '目前播放頭位置沒有可切開的片段' });
        return;
      }

      let lastRightId = state.ui.selectedClipId;
      store.commitTimeline((draft) => {
        for (const id of targets) {
          const res = splitClipAtTime(draft.clips, id, t);
          if (res.split) {
            draft.clips = res.clips;
            lastRightId = res.newClipIds[1];
          }
        }
      }, `已在播放頭切開 ${targets.length} 個片段`);
      store.updateUI({ selectedClipId: lastRightId });
    },

    deleteSelected(ripple = false) {
      const state = store.getState();
      const clipId = state.ui.selectedClipId;
      if (!clipId) return;
      const clip = state.timeline.clips.find((c) => c.id === clipId);
      if (!clip) return;
      const track = state.timeline.tracks.find((tr) => tr.id === clip.trackId);
      if (track?.locked) {
        store.updateUI({ statusMessage: '此軌道已鎖定，無法刪除' });
        return;
      }

      store.commitTimeline((draft) => {
        draft.clips = deleteClip(draft.clips, clipId, { ripple });
      }, ripple ? '已漣漪刪除片段並自動往前補齊空隙' : '已刪除選取片段');
    },
  };

  mountMediaPoolView(document.getElementById('pane-media-pool'), store, backupManager);
  const monitor = mountMonitorView(
    document.getElementById('pane-monitor'),
    store,
    compositor,
    transportActions
  );
  mountInspectorView(document.getElementById('pane-inspector'), store);
  mountTimelineView(document.getElementById('pane-timeline'), store, transportActions);
  mountExportModalView(document.body, store, compositor, audioEngine);
  mountProjectSetupModalView(document.body, store, backupManager);

  const inpProjName = document.getElementById('inp-project-name');
  const statusEl = document.getElementById('topbar-status-text');
  const backupPillEl = document.getElementById('backup-time-pill');
  const btnBackupNow = document.getElementById('btn-backup-now');

  inpProjName.addEventListener('change', () => {
    store.commitTimeline((draft) => {
      draft.name = inpProjName.value.trim() || '未命名 YouTube 專案';
    }, '已更新專案名稱');
  });

  btnBackupNow.addEventListener('click', async () => {
    if (!store.getState().ui.backupBound) {
      try {
        await backupManager.bindNewBackupFileHandle(store.getState().timeline.name);
      } catch {
        // ignore user cancel
      }
      return;
    }
    await backupManager.performBackup('manual');
  });

  document.getElementById('btn-reset-project').addEventListener('click', () => {
    stopPlayback();
    store.resetProject({ reopenSetupModal: true });
    renderCurrentFrame(true);
  });

  document.getElementById('btn-open-export').addEventListener('click', () => {
    stopPlayback();
    store.updateUI({ exportModalOpen: true });
  });

  // Protect against accidental tab close while editing
  window.addEventListener('beforeunload', (e) => {
    const st = store.getState();
    if (st.ui.projectInitialized && st.timeline.clips.length > 0) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  store.subscribe((state) => {
    statusEl.textContent = state.ui.statusMessage;
    if (state.ui.backupBound) {
      backupPillEl.textContent = `${state.ui.lastBackupTimeLabel} (每15分)`;
      btnBackupNow.classList.add('btn-active');
      btnBackupNow.title = `備份檔案：${state.ui.backupFileName}（點擊立即備份，或按 ⌘+S）`;
    } else {
      backupPillEl.textContent = '點此綁定';
      btnBackupNow.classList.remove('btn-active');
    }

    if (document.activeElement !== inpProjName) {
      inpProjName.value = state.timeline.name;
    }
    if (!state.ui.isPlaying && !state.ui.exportModalOpen) {
      renderCurrentFrame(true);
    }
  });

  window.addEventListener('keydown', (e) => {
    const state = store.getState();
    if (!state.ui.projectInitialized) return;

    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      backupManager.performBackup('manual');
      return;
    }

    const tag = (e.target?.tagName || '').toLowerCase();
    const isTyping =
      tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
    if (isTyping) return;
    if (state.ui.exportModalOpen) {
      if (e.key === 'Escape') store.updateUI({ exportModalOpen: false });
      return;
    }

    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) store.redo();
      else store.undo();
      return;
    }

    if (mod && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      transportActions.splitAtPlayhead();
      return;
    }

    if (e.code === 'Space' || e.key.toLowerCase() === 'k') {
      e.preventDefault();
      transportActions.togglePlay();
      return;
    }

    if (e.key.toLowerCase() === 'a' && !mod) {
      store.updateUI({ activeTool: 'select', statusMessage: '已切換至選取與修剪工具 (A)' });
      return;
    }

    if (e.key.toLowerCase() === 'b' && !mod) {
      store.updateUI({
        activeTool: 'blade',
        statusMessage: '已切換至剃刀切割工具 (B) — 點擊片段即可切開',
      });
      return;
    }

    if (e.key.toLowerCase() === 'n' && !mod) {
      const next = !store.getState().ui.snapEnabled;
      store.updateUI({ snapEnabled: next, statusMessage: next ? '磁吸對齊：開啟' : '磁吸對齊：關閉' });
      return;
    }

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      transportActions.stepFrames(e.shiftKey ? -10 : -1);
      return;
    }

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      transportActions.stepFrames(e.shiftKey ? 10 : 1);
      return;
    }

    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      transportActions.deleteSelected(e.shiftKey);
    }
  });

  renderCurrentFrame(true);
}

bootstrapApp();
