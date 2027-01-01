import { cloneClip, getProjectDuration } from './timelineOps.js';

const STORAGE_KEY = 'litecut_studio_project_v2';
const MAX_HISTORY = 50;

export function createInitialTracks() {
  return [
    { id: 't1', type: 'subtitle', name: 'T1 字幕軌', muted: false, solo: false, locked: false },
    { id: 'v2', type: 'video', name: 'V2 覆疊畫面', muted: false, solo: false, locked: false },
    { id: 'v1', type: 'video', name: 'V1 主影片軌', muted: false, solo: false, locked: false },
    { id: 'a1', type: 'audio', name: 'A1 原音/音效', muted: false, solo: false, locked: false },
    { id: 'a2', type: 'audio', name: 'A2 背景音樂', muted: false, solo: false, locked: false },
  ];
}

export function createDefaultTimelineState() {
  return {
    name: '未命名 YouTube 專案',
    settings: {
      resolution: '1080p', // '1080p' | '720p'
      fps: 30,
      previewScale: 0.35, // 0.35 = 384p ultra-smooth zero-lag preview; 0.5 = 540p; 1.0 = 1080p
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

export function createProjectStore({ skipInitialModal = false } = {}) {
  let timeline = createDefaultTimelineState();
  let mediaPool = []; // { id, name, type, file, objectUrl, duration, width, height, thumbUrl, peaks, sizeBytes, hasAudio }
  let missingMedia = []; // [{ id, name, type, duration, sizeBytes }] when restored from .litecut.json backup

  let ui = {
    projectInitialized: Boolean(skipInitialModal),
    backupBound: false,
    backupMode: 'unbound',
    backupFileName: '',
    lastBackupTimeLabel: '--:--',
    playhead: 0,
    seekGeneration: 0,
    isPlaying: false,
    selectedClipId: null,
    activeTool: 'select', // 'select' ('A') | 'blade' ('B')
    snapEnabled: true,
    zoomPxPerSec: 48,
    exportModalOpen: false,
    statusMessage: '就緒 — 預設啟用極速流暢預覽模式',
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
        const payload = {
          name: timeline.name,
          settings: timeline.settings,
          tracks: timeline.tracks,
          subtitleClips: timeline.clips.filter((c) => c.type === 'subtitle'),
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // ignore storage quota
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
      missingMedia,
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

  function initializeNewProject({ name, resolution = '1080p' } = {}) {
    undoStack.length = 0;
    redoStack.length = 0;
    missingMedia = [];
    timeline = createDefaultTimelineState();
    if (name) timeline.name = name;
    timeline.settings.resolution = resolution;
    ui = {
      ...ui,
      playhead: 0,
      isPlaying: false,
      selectedClipId: null,
    };
    schedulePersist();
    notify('timeline');
  }

  function restoreFromBackup(payload) {
    undoStack.length = 0;
    redoStack.length = 0;
    timeline = {
      name: payload.timeline.name || '還原的剪接專案',
      settings: {
        resolution: '1080p',
        fps: 30,
        previewScale: 0.35,
        ...(payload.timeline.settings || {}),
      },
      tracks: (payload.timeline.tracks || createInitialTracks()).map((t) => ({ ...t })),
      clips: (payload.timeline.clips || []).map(cloneClip),
    };

    const existingIds = new Set(mediaPool.map((m) => m.id));
    missingMedia = (payload.mediaDescriptors || []).filter((d) => !existingIds.has(d.id));
    schedulePersist();
    notify('timeline');
  }

  function commitTimeline(mutator, label = '編輯時間軸') {
    pushUndoSnapshot();
    const next = snapshotTimeline(timeline);
    const result = mutator(next);
    timeline = result || next;

    if (ui.selectedClipId && !timeline.clips.some((c) => c.id === ui.selectedClipId)) {
      ui.selectedClipId = null;
    }
    if (label) {
      ui = { ...ui, statusMessage: label };
    }
    schedulePersist();
    notify('timeline');
  }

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

  /**
   * Adds imported media to Media Pool, and automatically relinks any missing backup clips
   * matching the imported file's name!
   */
  function addMediaItem(item) {
    const matchedMissing = missingMedia.filter(
      (m) => m.name === item.name && m.type === item.type
    );

    if (matchedMissing.length > 0) {
      const oldIds = new Set(matchedMissing.map((m) => m.id));
      // Keep the first old ID so restored clips immediately reconnect without losing Undo
      const primaryOldId = matchedMissing[0].id;
      const relinkedItem = { ...item, id: primaryOldId };
      mediaPool = [...mediaPool.filter((m) => m.id !== primaryOldId), relinkedItem];
      missingMedia = missingMedia.filter((m) => !oldIds.has(m.id));

      if (oldIds.size > 1) {
        timeline = {
          ...timeline,
          clips: timeline.clips.map((c) =>
            oldIds.has(c.mediaId) ? { ...cloneClip(c), mediaId: primaryOldId } : c
          ),
        };
      }
      ui = { ...ui, statusMessage: `已自動重新連結備份專案素材：${item.name}` };
      notify('media');
      notify('timeline');
      return relinkedItem;
    }

    mediaPool = [...mediaPool, item];
    ui = { ...ui, statusMessage: `已載入素材：${item.name}` };
    notify('media');
    return item;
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

  function resetProject({ reopenSetupModal = true } = {}) {
    pushUndoSnapshot();
    timeline = createDefaultTimelineState();
    missingMedia = [];
    ui = {
      ...ui,
      projectInitialized: !reopenSetupModal,
      playhead: 0,
      isPlaying: false,
      selectedClipId: null,
      statusMessage: reopenSetupModal ? '請設定新專案與本機備份位置' : '已重置時間軸',
    };
    schedulePersist();
    notify('timeline');
  }

  function replaceMediaPool(nextItems = []) {
    const nextIds = new Set(nextItems.map((m) => m.id));
    for (const old of mediaPool) {
      if (!nextIds.has(old.id) && old.objectUrl && old.revokeOnRemove !== false) {
        try {
          URL.revokeObjectURL(old.objectUrl);
        } catch {
          // ignore
        }
      }
    }
    mediaPool = [...nextItems];
    notify('media');
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    getState,
    subscribe,
    initializeNewProject,
    restoreFromBackup,
    replaceMediaPool,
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
