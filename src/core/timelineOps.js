export const MIN_CLIP_DURATION = 0.15;
export const ADJACENT_EPSILON = 0.12;

export function makeId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Formats seconds into DaVinci Resolve style SMPTE timecode HH:MM:SS:FF.
 */
export function formatTimecode(seconds, fps = 30) {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalFrames = Math.floor(safe * fps + 1e-4);
  const ff = totalFrames % fps;
  const totalSeconds = Math.floor(totalFrames / fps);
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const hh = Math.floor(totalSeconds / 3600);
  return [hh, mm, ss, ff].map((v) => String(v).padStart(2, '0')).join(':');
}

export function getProjectDuration(clips) {
  if (!Array.isArray(clips) || clips.length === 0) return 0;
  let maxEnd = 0;
  for (const clip of clips) {
    const end = (clip.startTime || 0) + (clip.duration || 0);
    if (end > maxEnd) maxEnd = end;
  }
  return Number(maxEnd.toFixed(4));
}

export function cloneClip(clip) {
  return {
    ...clip,
    crop: clip.crop
      ? { ...clip.crop }
      : { top: 0, bottom: 0, left: 0, right: 0 },
    transitionIn: clip.transitionIn ? { ...clip.transitionIn } : { type: 'none', duration: 0.6 },
    transitionOut: clip.transitionOut ? { ...clip.transitionOut } : { type: 'none', duration: 0.6 },
    subtitleStyle: clip.subtitleStyle ? { ...clip.subtitleStyle } : undefined,
  };
}

export function isClipCompatibleWithTrack(clipType, trackType) {
  if (clipType === 'subtitle') return trackType === 'subtitle';
  if (clipType === 'video' || clipType === 'image') return trackType === 'video';
  if (clipType === 'audio') return trackType === 'audio';
  return false;
}

export function createSubtitleClip({
  id = makeId('clip'),
  trackId = 't1',
  startTime = 0,
  duration = 3.5,
  text = '輸入您的 YouTube 字幕',
  style = {},
} = {}) {
  return {
    id,
    trackId,
    mediaId: null,
    type: 'subtitle',
    name: text.slice(0, 18) || '字幕片段',
    startTime: Math.max(0, Number(startTime.toFixed(3))),
    duration: Math.max(MIN_CLIP_DURATION, Number(duration.toFixed(3))),
    sourceOffset: 0,
    fitMode: 'contain',
    crop: { top: 0, bottom: 0, left: 0, right: 0 },
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    transitionIn: { type: 'fade', duration: 0.25 },
    transitionOut: { type: 'fade', duration: 0.25 },
    subtitleStyle: {
      text,
      fontFamily: "'Noto Sans TC', sans-serif",
      fontSize: 60,
      fontWeight: 700,
      color: '#ffffff',
      strokeEnabled: true,
      strokeColor: '#101216',
      strokeWidth: 7,
      shadowEnabled: true,
      shadowColor: '#000000',
      shadowOpacity: 0.72,
      shadowBlur: 8,
      shadowOffsetX: 3,
      shadowOffsetY: 4,
      x: 0.5,
      y: 0.86,
      align: 'center',
      ...style,
    },
  };
}

export function createMediaClip({
  id = makeId('clip'),
  trackId,
  media,
  clipTypeOverride = null,
  nameOverride = null,
  startTime = 0,
  duration,
  linkedGroupId = null,
} = {}) {
  const effectiveType = clipTypeOverride || media.type;
  const defaultDuration =
    effectiveType === 'image'
      ? 4.0
      : Math.max(MIN_CLIP_DURATION, Number(media.duration || 5.0));
  const finalDuration = Number((duration ?? defaultDuration).toFixed(3));

  return {
    id,
    trackId,
    mediaId: media.id,
    type: effectiveType, // 'video' | 'audio' | 'image'
    name: nameOverride || media.name,
    linkedGroupId,
    startTime: Math.max(0, Number(startTime.toFixed(3))),
    duration: finalDuration,
    sourceOffset: 0,
    fitMode: 'contain', // 'contain' | 'cover'
    crop: { top: 0, bottom: 0, left: 0, right: 0 },
    volume: 1.0,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    transitionIn: { type: 'none', duration: 0.6 },
    transitionOut: { type: 'none', duration: 0.6 },
  };
}

/**
 * Adds a new track of type ('subtitle' | 'video' | 'audio') in standard DaVinci vertical order:
 * Subtitle tracks on top -> Video tracks in middle (higher V overlays lower V) -> Audio tracks on bottom.
 */
export function addTrack(tracks, type = 'video') {
  const prefixMap = { subtitle: 'T', video: 'V', audio: 'A' };
  const labelMap = { subtitle: '字幕軌', video: '影片軌', audio: '音訊軌' };
  const prefix = prefixMap[type] || 'V';
  const sameType = tracks.filter((t) => t.type === type);

  let maxNum = sameType.length;
  for (const t of sameType) {
    const m = String(t.name || t.id).match(/(\d+)/);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  const nextNum = maxNum + 1;
  const newTrack = {
    id: `${prefix.toLowerCase()}${nextNum}_${makeId('tr').slice(-4)}`,
    type,
    name: `${prefix}${nextNum} ${labelMap[type] || '軌道'}`,
    muted: false,
    locked: false,
  };

  if (type === 'subtitle') {
    return [newTrack, ...tracks];
  }
  if (type === 'video') {
    const firstNonSubIdx = tracks.findIndex((t) => t.type !== 'subtitle');
    if (firstNonSubIdx === -1) return [...tracks, newTrack];
    return [
      ...tracks.slice(0, firstNonSubIdx),
      newTrack,
      ...tracks.slice(firstNonSubIdx),
    ];
  }
  // audio appends to bottom
  return [...tracks, newTrack];
}

/**
 * Removes a track and its clips (keeps at least 1 track in project).
 */
export function removeTrack(tracks, clips, trackId) {
  if (tracks.length <= 1) {
    return { tracks, clips, removed: false };
  }
  if (!tracks.some((t) => t.id === trackId)) {
    return { tracks, clips, removed: false };
  }
  return {
    tracks: tracks.filter((t) => t.id !== trackId),
    clips: clips.filter((c) => c.trackId !== trackId),
    removed: true,
  };
}

function hasRangeOverlap(clips, trackId, start, end) {
  return clips.some((c) => {
    if (c.trackId !== trackId) return false;
    const cStart = c.startTime;
    const cEnd = c.startTime + c.duration;
    return start < cEnd - 0.02 && end > cStart + 0.02;
  });
}

/**
 * Inserts media onto the timeline.
 * When media.type === 'video', automatically separates the video visual clip onto a Video track
 * and its audio stream onto an Audio track (creating tracks automatically if needed).
 */
export function insertMediaSeparated({
  tracks,
  clips,
  media,
  preferredTrackId = null,
  startTime = null,
} = {}) {
  let nextTracks = tracks.map((t) => ({ ...t }));
  let nextClips = clips.map(cloneClip);

  if (media.type === 'video') {
    // 1. Resolve target video track
    let videoTrack =
      nextTracks.find(
        (t) => t.id === preferredTrackId && t.type === 'video' && !t.locked
      ) ||
      [...nextTracks].reverse().find((t) => t.type === 'video' && !t.locked); // Prefer V1 (bottom-most video track)

    if (!videoTrack) {
      nextTracks = addTrack(nextTracks, 'video');
      videoTrack = nextTracks.find((t) => t.type === 'video');
    }

    // Compute append time if startTime not explicitly dropped
    let insertTime = startTime;
    if (insertTime === null || insertTime === undefined) {
      let maxEnd = 0;
      for (const c of nextClips) {
        if (c.trackId === videoTrack.id) {
          maxEnd = Math.max(maxEnd, c.startTime + c.duration);
        }
      }
      insertTime = maxEnd;
    }
    insertTime = Number(Math.max(0, insertTime).toFixed(3));

    const groupId = makeId('grp');
    const videoClip = createMediaClip({
      trackId: videoTrack.id,
      media,
      clipTypeOverride: 'video',
      nameOverride: media.name,
      startTime: insertTime,
      linkedGroupId: groupId,
    });
    nextClips.push(videoClip);

    let audioClip = null;
    if (media.hasAudio !== false) {
      let audioTracks = nextTracks.filter((t) => t.type === 'audio' && !t.locked);
      if (audioTracks.length === 0) {
        nextTracks = addTrack(nextTracks, 'audio');
        audioTracks = nextTracks.filter((t) => t.type === 'audio' && !t.locked);
      }

      const endT = insertTime + videoClip.duration;
      const chosenAudioTrack =
        audioTracks.find((t) => !hasRangeOverlap(nextClips, t.id, insertTime, endT)) ||
        audioTracks[0];

      audioClip = createMediaClip({
        trackId: chosenAudioTrack.id,
        media,
        clipTypeOverride: 'audio',
        nameOverride: `${media.name} [音訊]`,
        startTime: insertTime,
        duration: videoClip.duration,
        linkedGroupId: groupId,
      });
      nextClips.push(audioClip);
    }

    nextClips = reconcileAdjacentVideoTransitions(nextClips);
    return {
      tracks: nextTracks,
      clips: nextClips,
      primaryClipId: videoClip.id,
      audioClipId: audioClip?.id || null,
    };
  }

  // Image or standalone Audio
  const neededTrackType = media.type === 'audio' ? 'audio' : 'video';
  let targetTrack =
    nextTracks.find(
      (t) => t.id === preferredTrackId && t.type === neededTrackType && !t.locked
    ) ||
    (neededTrackType === 'video'
      ? [...nextTracks].reverse().find((t) => t.type === 'video' && !t.locked)
      : nextTracks.find((t) => t.type === 'audio' && !t.locked));

  if (!targetTrack) {
    nextTracks = addTrack(nextTracks, neededTrackType);
    targetTrack = nextTracks.find((t) => t.type === neededTrackType);
  }

  let insertTime = startTime;
  if (insertTime === null || insertTime === undefined) {
    let maxEnd = 0;
    for (const c of nextClips) {
      if (c.trackId === targetTrack.id) {
        maxEnd = Math.max(maxEnd, c.startTime + c.duration);
      }
    }
    insertTime = maxEnd;
  }

  const clip = createMediaClip({
    trackId: targetTrack.id,
    media,
    startTime: Math.max(0, insertTime),
  });
  nextClips.push(clip);
  if (neededTrackType === 'video') {
    nextClips = reconcileAdjacentVideoTransitions(nextClips);
  }

  return {
    tracks: nextTracks,
    clips: nextClips,
    primaryClipId: clip.id,
    audioClipId: null,
  };
}

/**
 * Applies a transition change to either 'in' (head) or 'out' (tail) of a visual clip,
 * AND automatically echoes/synchronizes it with the adjacent clip's matching tail or head!
 */
export function applyLinkedTransition(clips, clipId, side, patch) {
  const next = clips.map(cloneClip);
  const target = next.find((c) => c.id === clipId);
  if (!target) return next;

  const trackVisualClips = next
    .filter((c) => c.trackId === target.trackId && (c.type === 'video' || c.type === 'image'))
    .sort((a, b) => a.startTime - b.startTime);

  const idx = trackVisualClips.findIndex((c) => c.id === clipId);

  if (side === 'out') {
    target.transitionOut = {
      type: 'none',
      duration: 0.6,
      ...(target.transitionOut || {}),
      ...patch,
    };
    if (idx !== -1 && idx + 1 < trackVisualClips.length) {
      const rightNeighbor = trackVisualClips[idx + 1];
      const gap = Math.abs(target.startTime + target.duration - rightNeighbor.startTime);
      if (gap <= ADJACENT_EPSILON) {
        rightNeighbor.transitionIn = { ...target.transitionOut };
      }
    }
  } else if (side === 'in') {
    target.transitionIn = {
      type: 'none',
      duration: 0.6,
      ...(target.transitionIn || {}),
      ...patch,
    };
    if (idx > 0) {
      const leftNeighbor = trackVisualClips[idx - 1];
      const gap = Math.abs(leftNeighbor.startTime + leftNeighbor.duration - target.startTime);
      if (gap <= ADJACENT_EPSILON) {
        leftNeighbor.transitionOut = { ...target.transitionIn };
      }
    }
  }

  return next;
}

/**
 * Ensures any two touching visual clips on the same track keep their tail/head transitions
 * echoed in harmony after moves, trims, or ripple deletes.
 */
export function reconcileAdjacentVideoTransitions(clips) {
  const next = clips.map(cloneClip);
  const byTrack = new Map();
  for (const c of next) {
    if (c.type !== 'video' && c.type !== 'image') continue;
    if (!byTrack.has(c.trackId)) byTrack.set(c.trackId, []);
    byTrack.get(c.trackId).push(c);
  }

  for (const trackClips of byTrack.values()) {
    trackClips.sort((a, b) => a.startTime - b.startTime);
    for (let i = 0; i + 1 < trackClips.length; i++) {
      const left = trackClips[i];
      const right = trackClips[i + 1];
      const gap = Math.abs(left.startTime + left.duration - right.startTime);
      if (gap > ADJACENT_EPSILON) continue;

      const outType = left.transitionOut?.type || 'none';
      const inType = right.transitionIn?.type || 'none';
      if (outType !== 'none' && inType === 'none') {
        right.transitionIn = { ...left.transitionOut };
      } else if (inType !== 'none' && outType === 'none') {
        left.transitionOut = { ...right.transitionIn };
      }
    }
  }

  return next;
}

/**
 * Splits a clip cleanly into two clips at splitTime (DaVinci Blade 'B' tool).
 */
export function splitClipAtTime(clips, clipId, splitTime, idGenerator = () => makeId('clip')) {
  const idx = clips.findIndex((c) => c.id === clipId);
  if (idx === -1) return { clips, split: false, newClipIds: [] };

  const target = clips[idx];
  const offset = splitTime - target.startTime;
  if (offset < MIN_CLIP_DURATION || target.duration - offset < MIN_CLIP_DURATION) {
    return { clips, split: false, newClipIds: [] };
  }

  const left = cloneClip(target);
  left.duration = Number(offset.toFixed(4));
  left.transitionOut = { type: 'none', duration: 0.6 };
  left.fadeOut = 0;

  const right = cloneClip(target);
  right.id = idGenerator();
  right.startTime = Number(splitTime.toFixed(4));
  right.duration = Number((target.duration - offset).toFixed(4));
  if (target.type === 'video' || target.type === 'audio') {
    right.sourceOffset = Number(((target.sourceOffset || 0) + offset).toFixed(4));
  }
  right.transitionIn = { type: 'none', duration: 0.6 };
  right.fadeIn = 0;

  const next = [...clips.slice(0, idx), left, right, ...clips.slice(idx + 1)];
  return { clips: next, split: true, newClipIds: [left.id, right.id] };
}

/**
 * Trims either the 'left' (In point) or 'right' (Out point) edge of a clip,
 * enforcing source duration limits for finite media (video/audio).
 */
export function trimClipEdge(clips, clipId, edge, targetEdgeTime, maxSourceDuration = Infinity) {
  const trimmed = clips.map((clip) => {
    if (clip.id !== clipId) return clip;
    const next = cloneClip(clip);
    const isFiniteSource =
      (clip.type === 'video' || clip.type === 'audio') && Number.isFinite(maxSourceDuration);

    if (edge === 'left') {
      const clipEnd = clip.startTime + clip.duration;
      let minStart = 0;
      if (isFiniteSource) {
        minStart = Math.max(0, clip.startTime - (clip.sourceOffset || 0));
      }
      const maxStart = clipEnd - MIN_CLIP_DURATION;
      const clampedStart = Math.min(maxStart, Math.max(minStart, targetEdgeTime));
      const delta = clampedStart - clip.startTime;

      next.startTime = Number(clampedStart.toFixed(4));
      next.duration = Number((clip.duration - delta).toFixed(4));
      if (clip.type === 'video' || clip.type === 'audio') {
        next.sourceOffset = Number(Math.max(0, (clip.sourceOffset || 0) + delta).toFixed(4));
      }
    } else if (edge === 'right') {
      const minEnd = clip.startTime + MIN_CLIP_DURATION;
      const maxEnd = isFiniteSource
        ? clip.startTime + (maxSourceDuration - (clip.sourceOffset || 0))
        : Infinity;
      const clampedEnd = Math.min(maxEnd, Math.max(minEnd, targetEdgeTime));
      next.duration = Number(Math.max(MIN_CLIP_DURATION, clampedEnd - clip.startTime).toFixed(4));
    }

    return next;
  });
  return reconcileAdjacentVideoTransitions(trimmed);
}

/**
 * Moves a clip to a new start time and optionally a compatible track.
 */
export function moveClip(clips, clipId, newStartTime, newTrackId = null, tracks = []) {
  const moved = clips.map((clip) => {
    if (clip.id !== clipId) return clip;
    const next = cloneClip(clip);
    next.startTime = Number(Math.max(0, newStartTime).toFixed(4));
    if (newTrackId && newTrackId !== clip.trackId) {
      const destTrack = tracks.find((t) => t.id === newTrackId);
      if (destTrack && !destTrack.locked && isClipCompatibleWithTrack(clip.type, destTrack.type)) {
        next.trackId = newTrackId;
      }
    }
    return next;
  });
  return reconcileAdjacentVideoTransitions(moved);
}

/**
 * Deletes a clip. When ripple is true (DaVinci Shift+Backspace), shifts subsequent clips
 * on the same track left to close the removed clip's duration gap.
 */
export function deleteClip(clips, clipId, { ripple = false } = {}) {
  const target = clips.find((c) => c.id === clipId);
  if (!target) return clips;

  const targetEnd = target.startTime + target.duration;
  const remaining = clips
    .filter((c) => c.id !== clipId)
    .map((clip) => {
      if (!ripple || clip.trackId !== target.trackId) return clip;
      if (clip.startTime >= targetEnd - 1e-3) {
        const next = cloneClip(clip);
        next.startTime = Number(Math.max(0, clip.startTime - target.duration).toFixed(4));
        return next;
      }
      return clip;
    });
  return reconcileAdjacentVideoTransitions(remaining);
}

/**
 * Magnetic snapping to playhead, timeline zero, and other clip boundaries.
 */
export function findSnapTime(
  clips,
  candidateTime,
  playheadTime,
  { excludeClipId = null, thresholdSeconds = 0.2 } = {}
) {
  const anchors = [0];
  if (Number.isFinite(playheadTime)) anchors.push(playheadTime);

  for (const clip of clips) {
    if (clip.id === excludeClipId) continue;
    anchors.push(clip.startTime);
    anchors.push(clip.startTime + clip.duration);
  }

  let bestTime = Math.max(0, candidateTime);
  let bestDist = thresholdSeconds + 1e-9;
  let snapped = false;

  for (const anchor of anchors) {
    const dist = Math.abs(candidateTime - anchor);
    if (dist <= thresholdSeconds && dist < bestDist) {
      bestDist = dist;
      bestTime = anchor;
      snapped = true;
    }
  }

  return { time: Number(Math.max(0, bestTime).toFixed(4)), snapped };
}
