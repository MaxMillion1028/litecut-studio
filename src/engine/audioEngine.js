/**
 * Multi-track Audio Engine for both low-overhead real-time preview
 * and 48kHz stereo OfflineAudioContext mastering for YouTube MP4 export.
 */
export function computeInstantClipGain(clip, trackMuted, timeSec) {
  if (trackMuted || clip.muted) return 0;
  const baseVol = Math.max(0, Math.min(2, clip.volume ?? 1));
  if (baseVol <= 0.0001) return 0;

  const elapsed = timeSec - clip.startTime;
  const remaining = clip.startTime + clip.duration - timeSec;
  if (elapsed < 0 || remaining < 0) return 0;

  let factor = 1;
  if (clip.fadeIn > 0 && elapsed < clip.fadeIn) {
    factor *= Math.max(0, Math.min(1, elapsed / clip.fadeIn));
  }
  if (clip.fadeOut > 0 && remaining < clip.fadeOut) {
    factor *= Math.max(0, Math.min(1, remaining / clip.fadeOut));
  }
  return baseVol * factor;
}

export function createAudioEngine() {
  const POOL_SIZE = 4; // Covers V1/V2 audio + A1/A2 BGM tracks simultaneously
  let liveCtx = null;

  const slots = Array.from({ length: POOL_SIZE }, () => {
    const el = document.createElement('audio');
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    return {
      el,
      clipId: null,
      mediaId: null,
      sourceNode: null,
      gainNode: null,
      lastUsed: 0,
    };
  });

  let tick = 1;

  function ensureLiveContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!liveCtx) {
      liveCtx = new AudioCtx();
    }
    if (liveCtx.state === 'suspended') {
      liveCtx.resume().catch(() => {});
    }
    return liveCtx;
  }

  function ensureSlotWebAudio(slot) {
    const ctx = ensureLiveContext();
    if (!ctx || slot.gainNode) return;
    try {
      slot.sourceNode = ctx.createMediaElementSource(slot.el);
      slot.gainNode = ctx.createGain();
      slot.sourceNode.connect(slot.gainNode);
      slot.gainNode.connect(ctx.destination);
      slot.el.volume = 1;
    } catch {
      // Fallback to element.volume (0..1) if MediaElementSource fails
    }
  }

  function acquireSlot(clip, media) {
    tick += 1;
    let slot = slots.find((s) => s.clipId === clip.id && s.mediaId === media.id);
    if (!slot) {
      slot =
        slots.find((s) => !s.clipId) ||
        [...slots].sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (slot.mediaId !== media.id) {
        slot.el.pause();
        slot.el.src = media.objectUrl;
        slot.mediaId = media.id;
      }
      slot.clipId = clip.id;
    }
    slot.lastUsed = tick;
    return slot;
  }

  function syncPreviewAudio(timeline, mediaPool, timeSec, isPlaying) {
    if (!isPlaying) {
      pauseAll();
      return;
    }

    ensureLiveContext();
    const mediaMap = new Map(mediaPool.map((m) => [m.id, m]));
    const trackMap = new Map(timeline.tracks.map((t) => [t.id, t]));

    const activeAudioClips = timeline.clips.filter((c) => {
      if (c.type !== 'video' && c.type !== 'audio') return false;
      return timeSec >= c.startTime && timeSec < c.startTime + c.duration;
    });

    const usedSlots = new Set();

    for (const clip of activeAudioClips) {
      const media = mediaMap.get(clip.mediaId);
      const track = trackMap.get(clip.trackId);
      if (!media || !track) continue;

      const gain = computeInstantClipGain(clip, track.muted, timeSec);
      const slot = acquireSlot(clip, media);
      usedSlots.add(slot);
      ensureSlotWebAudio(slot);

      const targetTime = Math.max(0, (clip.sourceOffset || 0) + (timeSec - clip.startTime));
      if (Math.abs(slot.el.currentTime - targetTime) > 0.25) {
        try {
          slot.el.currentTime = targetTime;
        } catch {
          // ignore before metadata ready
        }
      }

      if (slot.gainNode && liveCtx) {
        slot.gainNode.gain.setTargetAtTime(gain, liveCtx.currentTime, 0.02);
      } else {
        slot.el.volume = Math.max(0, Math.min(1, gain));
      }

      if (slot.el.paused && gain > 0.0001) {
        slot.el.play().catch(() => {});
      }
    }

    for (const slot of slots) {
      if (!usedSlots.has(slot)) {
        if (!slot.el.paused) slot.el.pause();
        slot.clipId = null;
      }
    }
  }

  function pauseAll() {
    for (const slot of slots) {
      if (!slot.el.paused) slot.el.pause();
    }
  }

  /**
   * Renders the entire timeline's multi-track audio mix offline at 48kHz stereo
   * (YouTube recommended audio sample rate) with exact volume and fade-in/out ramps.
   */
  async function renderOfflineMasterMix(timeline, mediaPool, totalDurationSec, sampleRate = 48000) {
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const totalFrames = Math.max(1, Math.ceil(totalDurationSec * sampleRate));

    if (!OfflineCtx) {
      return null;
    }

    const offline = new OfflineCtx(2, totalFrames, sampleRate);
    const trackMap = new Map(timeline.tracks.map((t) => [t.id, t]));
    const mediaMap = new Map(mediaPool.map((m) => [m.id, m]));

    const playableClips = timeline.clips.filter((c) => {
      if (c.type !== 'video' && c.type !== 'audio') return false;
      const track = trackMap.get(c.trackId);
      if (!track || track.muted || c.muted || (c.volume ?? 1) <= 0.001) return false;
      return c.duration > 0 && c.startTime < totalDurationSec;
    });

    if (playableClips.length === 0) {
      return await offline.startRendering();
    }

    // Decode each distinct media file at most once
    const decodedBuffers = new Map();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const decodeHelper = AudioCtx ? new AudioCtx({ sampleRate }) : null;

    try {
      for (const clip of playableClips) {
        if (decodedBuffers.has(clip.mediaId)) continue;
        const media = mediaMap.get(clip.mediaId);
        if (!media?.file) continue;
        try {
          const raw = await media.file.arrayBuffer();
          const buf = await (decodeHelper || offline).decodeAudioData(raw.slice(0));
          decodedBuffers.set(clip.mediaId, buf);
        } catch {
          // Video clip with no audio stream (silent video) -> safely mark null
          decodedBuffers.set(clip.mediaId, null);
        }
      }
    } finally {
      if (decodeHelper && decodeHelper.state !== 'closed') {
        try {
          await decodeHelper.close();
        } catch {
          // ignore
        }
      }
    }

    // Gentle master ceiling limiter (-0.8 dB) so 200% volume boosts never distort harshly
    const limiter = offline.createDynamicsCompressor();
    limiter.threshold.setValueAtTime(-1.0, 0);
    limiter.knee.setValueAtTime(3.0, 0);
    limiter.ratio.setValueAtTime(12.0, 0);
    limiter.attack.setValueAtTime(0.003, 0);
    limiter.release.setValueAtTime(0.15, 0);
    limiter.connect(offline.destination);

    for (const clip of playableClips) {
      const audioBuf = decodedBuffers.get(clip.mediaId);
      if (!audioBuf) continue;

      const sourceOffset = Math.max(0, clip.sourceOffset || 0);
      const availableDur = Math.max(0, audioBuf.duration - sourceOffset);
      const playDur = Math.min(clip.duration, availableDur, totalDurationSec - clip.startTime);
      if (playDur <= 0.01) continue;

      const src = offline.createBufferSource();
      src.buffer = audioBuf;

      const gainNode = offline.createGain();
      const targetVol = Math.max(0, Math.min(2.0, clip.volume ?? 1.0));
      const startT = Math.max(0, clip.startTime);
      const endT = startT + playDur;
      const fadeIn = Math.max(0, Math.min(playDur * 0.9, clip.fadeIn || 0));
      const fadeOut = Math.max(0, Math.min(playDur - fadeIn, clip.fadeOut || 0));

      if (fadeIn > 0.005) {
        gainNode.gain.setValueAtTime(0.0001, startT);
        gainNode.gain.linearRampToValueAtTime(targetVol, startT + fadeIn);
      } else {
        gainNode.gain.setValueAtTime(targetVol, startT);
      }

      if (fadeOut > 0.005) {
        gainNode.gain.setValueAtTime(targetVol, Math.max(startT + fadeIn, endT - fadeOut));
        gainNode.gain.linearRampToValueAtTime(0.0001, endT);
      }

      src.connect(gainNode);
      gainNode.connect(limiter);
      src.start(startT, sourceOffset, playDur);
    }

    return await offline.startRendering();
  }

  /**
   * Builds a real-time audio graph routed into a MediaStreamAudioDestinationNode
   * for the Safari MediaRecorder fallback path.
   */
  function createLiveMixStreamForFallback(audioBuffer) {
    const ctx = ensureLiveContext();
    if (!ctx || !audioBuffer) return null;
    const dest = ctx.createMediaStreamDestination();
    const src = ctx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(dest);
    return { stream: dest.stream, start: () => src.start(), stop: () => { try { src.stop(); } catch {} } };
  }

  return {
    syncPreviewAudio,
    pauseAll,
    ensureLiveContext,
    renderOfflineMasterMix,
    createLiveMixStreamForFallback,
  };
}
