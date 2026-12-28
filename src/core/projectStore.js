import { cloneClip, getProjectDuration } from './timelineOps.js';

const STORAGE_KEY = 'litecut_studio_project_v1';
const MAX_HISTORY = 50;

export function createInitialTracks() {
  return [
    { id: 't1', type: 'subtitle', name: 'T1 字幕軌', muted: false, locked: false },
    { id: 'v2', type: 'video', name: 'V2 覆疊畫面', muted: false, locked: false },
    { id: 'v1', type: 'video', name: 'V1 主影片軌', muted: false, locked: false },
    { id: 'a1', type: 'audio', name: 'A1 原音/音效', muted: false, locked: false },
    { id: 'a2', type: 'audio', name: 'A2 背景音樂', muted: false, locked: false },
  ];
}

export function createDefaultTimelineState() {
  return {
    name: '未命名 YouTube 專案',
    settings: {
      resolution: '1080p', // '1080p' | '720p'
      fps: 30,
      previewScale: 0.5, // 0.5 = 540p lightweight preview; 1.0 = 1080p crisp preview
    },
    tracks: createInitialTracks(),
    clips: [],
  };
}

function snapshotTimeline(timeline) {
  return {
    name: timeline.name,
    settings: { ...timeline.settings },
    tracks: timeline.tracks.map((t) => ({ ...t })),
    clips: timeline.clips.map(cloneClip),
  };
}

export function createProjectStore() {
  let timeline = createDefaultTimelineState();

  // Runtime UI & Media Pool state (blobs/objectURLs live here, not duplicated in Undo snapshots)
  let mediaPool = []; // { id, name, type, file, objectUrl, duration, width, height, thumbUrl, peaks, sizeBytes }
  let ui = {
    playhead: 0,
    isPlaying: false,
    selectedClipId: null,
    activeTool: 'select', // 'select' ('A') | 'blade' ('B')
    snapEnabled: true,
    zoomPxPerSec: 48,
    exportModalOpen: false,
    statusMessage: '就緒 — 預設啟用 540p 省電順暢預覽模式',
  };

  const undoStack = [];
  const redoStack = [];
  const listeners = new Set();
  let saveTimer = null;

  function schedulePersist() {
    if (typeof localStorage === 'undefined') return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        // Persist subtitle-only or project structure metadata gently
        const payload = {
          name: timeline.name,
          settings: timeline.settings,
          tracks: timeline.tracks,
          subtitleClips: timeline.clips.filter((c) => c.type === 'subtitle'),
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // Ignore quota issues cleanly
      }
    }, 500);
  }

  function notify(reason = 'update') {
    const state = getState();
    for (const listener of listeners) {
      listener(state, reason);
    }
  }

  function getState() {
    return {
      timeline,
      mediaPool,
      ui,
      duration: getProjectDuration(timeline.clips),
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
    };
  }

  function pushUndoSnapshot() {
    undoStack.push(snapshotTimeline(timeline));
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack.length = 0;
  }

  /**
   * Commits an undoable timeline mutation.
   */
  function commitTimeline(mutator, label = '編輯時間軸') {
    pushUndoSnapshot();
    const next = snapshotTimeline(timeline);
    const result = mutator(next);
    timeline = result || next;

    // Clear selection if selected clip was deleted
    if (ui.selectedClipId && !timeline.clips.some((c) => c.id === ui.selectedClipId)) {
      ui.selectedClipId = null;
    }
    if (label) {
      ui = { ...ui, statusMessage: label };
    }
    schedulePersist();
    notify('timeline');
  }

  /**
   * Live preview during mouse drag (call recordSnapshotBeforeDrag once on pointerdown).
   */
  function recordDragStart() {
    pushUndoSnapshot();
  }

  function mutateTimelineLive(mutator) {
    const next = snapshotTimeline(timeline);
    const result = mutator(next);
    timeline = result || next;
    notify('timeline-live');
  }

  function updateUI(patch, reason = 'ui') {
    ui = { ...ui, ...(typeof patch === 'function' ? patch(ui) : patch) };
    notify(reason);
  }

  function addMediaItem(item) {
    mediaPool = [...mediaPool, item];
    ui = { ...ui, statusMessage: `已載入素材：${item.name}` };
    notify('media');
  }

  function removeMediaItem(mediaId) {
    const target = mediaPool.find((m) => m.id === mediaId);
    if (target?.objectUrl && target.revokeOnRemove !== false) {
      try {
        URL.revokeObjectURL(target.objectUrl);
      } catch {
        // ignore
      }
    }
    mediaPool = mediaPool.filter((m) => m.id !== mediaId);
    commitTimeline((draft) => {
      draft.clips = draft.clips.filter((c) => c.mediaId !== mediaId);
    }, '已移除素材與關聯片段');
    notify('media');
  }

  function undo() {
    if (undoStack.length === 0) return false;
    redoStack.push(snapshotTimeline(timeline));
    timeline = undoStack.pop();
    if (ui.selectedClipId && !timeline.clips.some((c) => c.id === ui.selectedClipId)) {
      ui = { ...ui, selectedClipId: null };
    }
    ui = { ...ui, statusMessage: '已復原上一步 (Undo)' };
    schedulePersist();
    notify('timeline');
    return true;
  }

  function redo() {
    if (redoStack.length === 0) return false;
    undoStack.push(snapshotTimeline(timeline));
    timeline = redoStack.pop();
    ui = { ...ui, statusMessage: '已重做步驟 (Redo)' };
    schedulePersist();
    notify('timeline');
    return true;
  }

  function resetProject() {
    pushUndoSnapshot();
    timeline = createDefaultTimelineState();
    ui = {
      ...ui,
      playhead: 0,
      isPlaying: false,
      selectedClipId: null,
      statusMessage: '已建立空白專案',
    };
    schedulePersist();
    notify('timeline');
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    getState,
    subscribe,
    commitTimeline,
    recordDragStart,
    mutateTimelineLive,
    updateUI,
    addMediaItem,
    removeMediaItem,
    undo,
    redo,
    resetProject,
  };
}
