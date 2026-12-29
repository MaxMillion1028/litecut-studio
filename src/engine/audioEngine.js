/**
 * Stutter-Free Multi-Track Audio Engine.
 * - Eliminates double-demuxing: when a separated Audio clip on A1/A2 is in sync with an active
 *   <video> decoder in compositor, routes audio directly from that <video> element!
 * - Eliminates currentTime micro-seek thrashing during playback so audio ringbuffers never drop out.
 * - OfflineAudioContext 48kHz stereo master mixing for YouTube MP4 export.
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

function ensureOffscreenAudioHost() {
  if (typeof document === 'undefined') return null;
  let host = document.getElementById('litecut-offscreen-decoders');
  if (!host) {
    host = document.createElement('div');
    host.id = 'litecut-offscreen-decoders';
    host.style.cssText =
      'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0.001;pointer-events:none;overflow:hidden;';
    document.body.appendChild(host);
  }
  return host;
}

export function createAudioEngine() {
  const POOL_SIZE = 4;
  const domHost = ensureOffscreenAudioHost();
  let liveCtx = null;

  const slots = Array.from({ length: POOL_SIZE }, () => {
    const el = document.createElement('audio');
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    if (domHost) domHost.appendChild(el);
    return {
      el,
      clipId: null,
      mediaId: null,
      sourceNode: null,
      gainNode: null,
      lastUsed: 0,
      lastSeekGen: -1,
      lastSeekWallMs: 0,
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

  function ensureElementWebAudio(holder, el) {
    const ctx = ensureLiveContext();
    if (!ctx || holder.audioGainNode || holder.gainNode) return;
    try {
      const src = ctx.createMediaElementSource(el);
      const gain = ctx.createGain();
      src.connect(gain);
      gain.connect(ctx.destination);
      el.volume = 1;
      holder.audioSourceNode = src;
      holder.audioGainNode = gain;
      holder.sourceNode = src;
      holder.gainNode = gain;
    } catch {
      // Fallback to element.volume
    }
  }

  function applyGainSmooth(holder, el, gainValue) {
    const g = Math.max(0, Math.min(2, gainValue));
    const gainNode = holder.audioGainNode || holder.gainNode;
    if (gainNode && liveCtx) {
      gainNode.gain.setTargetAtTime(g, liveCtx.currentTime, 0.018);
    } else {
      el.volume = Math.max(0, Math.min(1, g));
    }
  }

  function acquireAudioSlot(clip, media) {
    tick += 1;
    let slot = slots.find((s) => s.clipId === clip.id && s.mediaId === media.id);
    let reassigned = false;
    if (!slot) {
      reassigned = true;
      slot =
        slots.find((s) => !s.clipId && s.mediaId === media.id) ||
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
    return { slot, reassigned };
  }

  /**
   * Synchronizes real-time preview audio across all active audio clips (and any legacy unsplit video clips).
   * Shares active <video> decoders from compositor whenever mediaId + sourceTime match!
   */
  function syncPreviewAudio(timeline, mediaPool, timeSec, isPlaying, compositor, seekGeneration = 0) {
    const allVideoSlots = compositor ? compositor.getAllVideoSlots() : [];

    if (!isPlaying) {
      pauseAll(allVideoSlots);
      return;
    }

    ensureLiveContext();
    const mediaMap = new Map(mediaPool.map((m) => [m.id, m]));
    const trackMap = new Map(timeline.tracks.map((t) => [t.id, t]));
    const activeVideoSlots = compositor ? compositor.getActiveVideoSlots() : [];
    const claimedVideoSlots = new Set();

    // Only play 'audio' clips (since videos split their audio onto A-tracks!).
    const activeAudioClips = timeline.clips.filter((c) => {
      if (c.type !== 'audio') return false;
      return timeSec >= c.startTime && timeSec < c.startTime + c.duration;
    });

    const usedAudioSlots = new Set();

    for (const clip of activeAudioClips) {
      const media = mediaMap.get(clip.mediaId);
      const track = trackMap.get(clip.trackId);
      if (!media || !track) continue;

      const gain = computeInstantClipGain(clip, track.muted, timeSec);
      const targetTime = Math.max(0, (clip.sourceOffset || 0) + (timeSec - clip.startTime));

      // Check if compositor is ALREADY decoding this exact video file at this exact sourceTime!
      if (media.type === 'video') {
        const sharedVSlot = activeVideoSlots.find(
          (vs) =>
            !claimedVideoSlots.has(vs) &&
            vs.mediaId === media.id &&
            Math.abs(vs.targetSourceTime - targetTime) < 0.09
        );

        if (sharedVSlot) {
          claimedVideoSlots.add(sharedVSlot);
          ensureElementWebAudio(sharedVSlot, sharedVSlot.el);
          sharedVSlot.el.muted = gain <= 0.0002;
          applyGainSmooth(sharedVSlot, sharedVSlot.el, gain);
          continue;
        }
      }

      // Standalone audio file (.mp3/.wav/.m4a) OR unlinked/slipped video audio clip
      const { slot, reassigned } = acquireAudioSlot(clip, media);
      usedAudioSlots.add(slot);
      ensureElementWebAudio(slot, slot.el);

      const now = performance.now();
      const explicitSeek = slot.lastSeekGen !== seekGeneration || reassigned;

      if (explicitSeek) {
        slot.lastSeekGen = seekGeneration;
        slot.lastSeekWallMs = now;
        if (Math.abs(slot.el.currentTime - targetTime) > 0.06) {
          try {
            slot.el.currentTime = targetTime;
          } catch {
            // ignore before metadata
          }
        }
      } else if (
        !slot.el.seeking &&
        slot.el.readyState >= 2 &&
        now - slot.lastSeekWallMs > 950 &&
        Math.abs(slot.el.currentTime - targetTime) > 0.85
      ) {
        slot.lastSeekWallMs = now;
        try {
          slot.el.currentTime = targetTime;
        } catch {
          // ignore
        }
      }

      applyGainSmooth(slot, slot.el, gain);

      if (slot.el.paused && gain > 0.0001) {
        slot.el.play().catch(() => {});
      }
    }

    // Mute any unclaimed <video> decoders so visual-only video clips never leak audio
    for (const vs of allVideoSlots) {
      if (!claimedVideoSlots.has(vs)) {
        vs.el.muted = true;
        if (vs.audioGainNode && liveCtx) {
          vs.audioGainNode.gain.setTargetAtTime(0, liveCtx.currentTime, 0.01);
        }
      }
    }

    // Pause unused <audio> slots
    for (const slot of slots) {
      if (!usedAudioSlots.has(slot)) {
        if (!slot.el.paused) slot.el.pause();
        slot.clipId = null;
      }
    }
  }

  function pauseAll(videoSlots = []) {
    for (const slot of slots) {
      if (!slot.el.paused) slot.el.pause();
    }
    for (const vs of videoSlots) {
      vs.el.muted = true;
    }
  }

  /**
   * Renders 48kHz stereo master mix offline for YouTube MP4 export.
   * Mixes all unmuted 'audio' track clips (including separated video audio + BGM).
   */
  async function renderOfflineMasterMix(timeline, mediaPool, totalDurationSec, sampleRate = 48000) {
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const totalFrames = Math.max(1, Math.ceil(totalDurationSec * sampleRate));
    if (!OfflineCtx) return null;

    const offline = new OfflineCtx(2, totalFrames, sampleRate);
    const trackMap = new Map(timeline.tracks.map((t) => [t.id, t]));
    const mediaMap = new Map(mediaPool.map((m) => [m.id, m]));

    const playableClips = timeline.clips.filter((c) => {
      if (c.type !== 'audio') return false;
      const track = trackMap.get(c.trackId);
      if (!track || track.muted || c.muted || (c.volume ?? 1) <= 0.001) return false;
      return c.duration > 0 && c.startTime < totalDurationSec;
    });

    if (playableClips.length === 0) {
      return await offline.startRendering();
    }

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

  function createLiveMixStreamForFallback(audioBuffer) {
    const ctx = ensureLiveContext();
    if (!ctx || !audioBuffer) return null;
    const dest = ctx.createMediaStreamDestination();
    const src = ctx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(dest);
    return {
      stream: dest.stream,
      start: () => src.start(),
      stop: () => {
        try {
          src.stop();
        } catch {
          // ignore
        }
      },
    };
  }

  return {
    syncPreviewAudio,
    pauseAll,
    ensureLiveContext,
    renderOfflineMasterMix,
    createLiveMixStreamForFallback,
  };
}
