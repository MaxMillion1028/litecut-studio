export const MIN_CLIP_DURATION = 0.15;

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
    transitionIn: clip.transitionIn ? { ...clip.transitionIn } : { type: 'none', duration: 0.5 },
    transitionOut: clip.transitionOut ? { ...clip.transitionOut } : { type: 'none', duration: 0.5 },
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
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    transitionIn: { type: 'fade', duration: 0.25 },
    transitionOut: { type: 'fade', duration: 0.25 },
    subtitleStyle: {
      text,
      fontFamily: "'Noto Sans TC', 'PingFang TC', sans-serif",
      fontSize: 58,
      fontWeight: 700,
      color: '#ffffff',
      strokeColor: '#101216',
      strokeWidth: 7,
      bgColor: '#0b0d10',
      bgOpacity: 0.48,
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
  startTime = 0,
  duration,
} = {}) {
  const defaultDuration =
    media.type === 'image'
      ? 4.0
      : Math.max(MIN_CLIP_DURATION, Number(media.duration || 5.0));
  const finalDuration = Number((duration ?? defaultDuration).toFixed(3));
  return {
    id,
    trackId,
    mediaId: media.id,
    type: media.type, // 'video' | 'audio' | 'image'
    name: media.name,
    startTime: Math.max(0, Number(startTime.toFixed(3))),
    duration: finalDuration,
    sourceOffset: 0,
    fitMode: 'contain', // 'contain' | 'cover'
    volume: 1.0,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    transitionIn: { type: 'none', duration: 0.5 },
    transitionOut: { type: 'none', duration: 0.5 },
  };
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
  left.transitionOut = { type: 'none', duration: 0.5 };
  left.fadeOut = 0;

  const right = cloneClip(target);
  right.id = idGenerator();
  right.startTime = Number(splitTime.toFixed(4));
  right.duration = Number((target.duration - offset).toFixed(4));
  if (target.type === 'video' || target.type === 'audio') {
    right.sourceOffset = Number(((target.sourceOffset || 0) + offset).toFixed(4));
  }
  right.transitionIn = { type: 'none', duration: 0.5 };
  right.fadeIn = 0;

  const next = [...clips.slice(0, idx), left, right, ...clips.slice(idx + 1)];
  return { clips: next, split: true, newClipIds: [left.id, right.id] };
}

/**
 * Trims either the 'left' (In point) or 'right' (Out point) edge of a clip,
 * enforcing source duration limits for finite media (video/audio).
 */
export function trimClipEdge(clips, clipId, edge, targetEdgeTime, maxSourceDuration = Infinity) {
  return clips.map((clip) => {
    if (clip.id !== clipId) return clip;
    const next = cloneClip(clip);
    const isFiniteSource =
      (clip.type === 'video' || clip.type === 'audio') && Number.isFinite(maxSourceDuration);

    if (edge === 'left') {
      const clipEnd = clip.startTime + clip.duration;
      let minStart = Math.max(0, clipEnd - Infinity);
      if (isFiniteSource) {
        // sourceOffset cannot drop below 0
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
}

/**
 * Moves a clip to a new start time and optionally a compatible track.
 */
export function moveClip(clips, clipId, newStartTime, newTrackId = null, tracks = []) {
  return clips.map((clip) => {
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
}

/**
 * Deletes a clip. When ripple is true (DaVinci Shift+Backspace), shifts subsequent clips
 * on the same track left to close the removed clip's duration gap.
 */
export function deleteClip(clips, clipId, { ripple = false } = {}) {
  const target = clips.find((c) => c.id === clipId);
  if (!target) return clips;

  const targetEnd = target.startTime + target.duration;
  return clips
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
