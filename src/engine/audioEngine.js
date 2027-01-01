/**
 * True Multi-Track Concurrent Audio Mixer Engine (v4).
 *
 * - Every audio clip on A1, A2, A3, A4... gets its own dedicated <audio> decoder & WebAudio GainNode
 *   mixed simultaneously through a shared -1.0 dB studio brickwall limiter!
 * - Video elements in compositor stay 100% muted permanently, eliminating all shared-decoder mute flicker!
 * - Supports unlimited parallel audio tracks (auto-expanding decoder pool up to 16 simultaneous streams),
 *   1.8s lookahead pre-warming, Track Mute (M), and Track Solo (S) in both Live Preview and YouTube MP4 Export!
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

export function isAudioTrackEffectivelyMuted(track, anyAudioTrackSoloed) {
  if (!track || track.muted) return true;
  if (anyAudioTrackSoloed && !track.solo) return true;
  return false;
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
  const INITIAL_POOL_SIZE = 8;
  const MAX_POOL_SIZE = 16;
  const domHost = ensureOffscreenAudioHost();
  let liveCtx = null;
  let masterLimiter = null;
  let tick = 1;

  function createAudioSlotObject() {
    const el = document.createElement('audio');
    el.preload = 'auto';
    // NOTE: Do NOT set crossOrigin='anonymous' on local blob: URLs (causes WebKit/Safari MediaElementSource silence!)
    if (domHost) domHost.appendChild(el);
    return {
      el,
      clipId: null,
      mediaId: null,
      isPrewarmed: false,
      sourceNode: null,
      gainNode: null,
      lastUsed: 0,
      lastSeekGen: -1,
      lastSeekWallMs: 0,
    };
  }

  const slots = Array.from({ length: INITIAL_POOL_SIZE }, createAudioSlotObject);

  function ensureLiveContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!liveCtx) {
      liveCtx = new AudioCtx();
      // Shared master anti-clipping limiter so A1 + A2 + A3 playing simultaneously never distorts!
      masterLimiter = liveCtx.createDynamicsCompressor();
      masterLimiter.threshold.setValueAtTime(-1.2, 0);
      masterLimiter.knee.setValueAtTime(4.0, 0);
      masterLimiter.ratio.setValueAtTime(12.0, 0);
      masterLimiter.attack.setValueAtTime(0.003, 0);
      masterLimiter.release.setValueAtTime(0.15, 0);
      masterLimiter.connect(liveCtx.destination);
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
      const src = ctx.createMediaElementSource(slot.el);
      const gain = ctx.createGain();
      src.connect(gain);
      gain.connect(masterLimiter || ctx.destination);
      slot.el.volume = 1;
      slot.sourceNode = src;
      slot.gainNode = gain;
    } catch {
      // Fallback to native element.volume (0..1)
    }
  }

  function applyGainSmooth(slot, gainValue) {
    const g = Math.max(0, Math.min(2, gainValue));
    slot.el.muted = g <= 0.0001;
    if (slot.gainNode && liveCtx) {
      slot.gainNode.gain.setTargetAtTime(g, liveCtx.currentTime, 0.015);
    } else {
      slot.el.volume = Math.max(0, Math.min(1, g));
    }
  }

  function acquireAudioSlot(clipId, media, protectedSet) {
    tick += 1;
    // 1. Already bound to this exact clipId + mediaId (seamless continuation!)
    let slot = slots.find((s) => s.clipId === clipId && s.mediaId === media.id);
    if (slot) {
      slot.lastUsed = tick;
      return { slot, reassigned: false };
    }

    // 2. Idle slot already loaded with same mediaId
    slot = slots.find((s) => !protectedSet.has(s) && !s.clipId && s.mediaId === media.id);

    // 3. Any idle slot not currently active
    if (!slot) {
      slot = slots.find((s) => !protectedSet.has(s) && !s.clipId);
    }

    // 4. Dynamically expand pool if user has >8 simultaneous audio tracks playing at once!
    if (!slot && slots.length < MAX_POOL_SIZE) {
      slot = createAudioSlotObject();
      slots.push(slot);
    }

    // 5. Least-recently-used unprotected slot
    if (!slot) {
      const candidates = slots.filter((s) => !protectedSet.has(s));
      const pool = candidates.length > 0 ? candidates : slots;
      slot = [...pool].sort((a, b) => a.lastUsed - b.lastUsed)[0];
    }

    if (slot.mediaId !== media.id) {
      slot.el.pause();
      slot.el.src = media.objectUrl;
      slot.mediaId = media.id;
    }
    slot.clipId = clipId;
    slot.isPrewarmed = false;
    slot.lastUsed = tick;
    return { slot, reassigned: true };
  }

  /**
   * Synchronizes ALL concurrent audio tracks (A1 video voice + A2 BGM + A3 SFX + ...) simultaneously!
   */
  function syncPreviewAudio(
    timeline,
    mediaPool,
    timeSec,
    isPlaying,
    compositor = null,
    seekGeneration = 0
  ) {
    const allVideoSlots = compositor ? compositor.getAllVideoSlots() : [];
    // Ensure all visual <video> elements stay permanently muted so audio comes 100% cleanly from audio tracks
    for (const vs of allVideoSlots) {
      if (!vs.el.muted) vs.el.muted = true;
    }

    if (!isPlaying) {
      pauseAll(allVideoSlots);
      return;
    }

    ensureLiveContext();
    const mediaMap = new Map(mediaPool.map((m) => [m.id, m]));
    const trackMap = new Map(timeline.tracks.map((t) => [t.id, t]));
    const anyAudioSolo = timeline.tracks.some((t) => t.type === 'audio' && Boolean(t.solo));

    const activeAudioClips = timeline.clips.filter(
      (c) => c.type === 'audio' && timeSec >= c.startTime && timeSec < c.startTime + c.duration
    );

    const protectedSlots = new Set();

    // 1. Play ALL active audio clips across all parallel audio tracks concurrently!
    for (const clip of activeAudioClips) {
      const media = mediaMap.get(clip.mediaId);
      const track = trackMap.get(clip.trackId);
      if (!media || !track) continue;

      const trackEffMuted = isAudioTrackEffectivelyMuted(track, anyAudioSolo);
      const gain = computeInstantClipGain(clip, trackEffMuted, timeSec);
      const targetTime = Math.max(0, (clip.sourceOffset || 0) + (timeSec - clip.startTime));

      const { slot, reassigned } = acquireAudioSlot(clip.id, media, protectedSlots);
      protectedSlots.add(slot);
      ensureSlotWebAudio(slot);

      const now = performance.now();
      const explicitSeek =
        (slot.lastSeekGen !== seekGeneration || reassigned) && !slot.isPrewarmed;

      if (slot.isPrewarmed) {
        slot.isPrewarmed = false;
        slot.lastSeekGen = seekGeneration;
        slot.lastSeekWallMs = now;
        if (Math.abs(slot.el.currentTime - targetTime) > 0.16 && !slot.el.seeking) {
          try {
            slot.el.currentTime = targetTime;
          } catch {}
        }
      } else if (explicitSeek) {
        slot.lastSeekGen = seekGeneration;
        slot.lastSeekWallMs = now;
        if (Math.abs(slot.el.currentTime - targetTime) > 0.06) {
          try {
            slot.el.currentTime = targetTime;
          } catch {}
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
        } catch {}
      }

      applyGainSmooth(slot, gain);

      if (slot.el.paused && gain > 0.0001) {
        slot.el.play().catch(() => {});
      } else if (!slot.el.paused && gain <= 0.0001) {
        // Keep playing silently if track is temporarily solo-muted so un-soloing is instant in-sync!
        slot.el.muted = true;
      }
    }

    // 2. Pre-warm upcoming audio clips 1.8s ahead so BGM & SFX enter on the exact beat with 0ms lag!
    const lookahead = timeSec + 1.8;
    for (const clip of timeline.clips) {
      if (clip.type !== 'audio') continue;
      if (clip.startTime > timeSec && clip.startTime <= lookahead) {
        const media = mediaMap.get(clip.mediaId);
        if (!media) continue;
        let existing = slots.find((s) => s.clipId === clip.id && s.mediaId === media.id);
        if (!existing) {
          const acq = acquireAudioSlot(clip.id, media, protectedSlots);
          if (protectedSlots.has(acq.slot)) continue;
          existing = acq.slot;
        }
        if (protectedSlots.has(existing)) continue;

        if (!existing.el.paused) existing.el.pause();
        const startOffset = Math.max(0, clip.sourceOffset || 0);
        if (!existing.isPrewarmed || Math.abs(existing.el.currentTime - startOffset) > 0.1) {
          try {
            existing.el.currentTime = startOffset;
            existing.isPrewarmed = true;
            existing.lastSeekGen = seekGeneration;
          } catch {}
        }
        protectedSlots.add(existing);
      }
    }

    // 3. Pause and release unused audio slots
    for (const slot of slots) {
      if (!protectedSlots.has(slot)) {
        if (!slot.el.paused) slot.el.pause();
        slot.clipId = null;
        slot.isPrewarmed = false;
      }
    }
  }

  function pauseAll(videoSlots = []) {
    for (const slot of slots) {
      if (!slot.el.paused) slot.el.pause();
      slot.isPrewarmed = false;
    }
    for (const vs of videoSlots) {
      vs.el.muted = true;
    }
  }

  /**
   * Renders 48kHz stereo master mix offline for YouTube MP4 export,
   * summing all unmuted/soloed parallel audio tracks (A1 + A2 + A3 + ...) simultaneously!
   */
  async function renderOfflineMasterMix(timeline, mediaPool, totalDurationSec, sampleRate = 48000) {
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const totalFrames = Math.max(1, Math.ceil(totalDurationSec * sampleRate));
    if (!OfflineCtx) return null;

    const offline = new OfflineCtx(2, totalFrames, sampleRate);
    const trackMap = new Map(timeline.tracks.map((t) => [t.id, t]));
    const mediaMap = new Map(mediaPool.map((m) => [m.id, m]));
    const anyAudioSolo = timeline.tracks.some((t) => t.type === 'audio' && Boolean(t.solo));

    const playableClips = timeline.clips.filter((c) => {
      if (c.type !== 'audio') return false;
      const track = trackMap.get(c.trackId);
      if (isAudioTrackEffectivelyMuted(track, anyAudioSolo)) return false;
      if (c.muted || (c.volume ?? 1) <= 0.001) return false;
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
          // Decode directly without raw.slice(0) so large video files don't allocate double RAM!
          const raw = await media.file.arrayBuffer();
          const buf = await (decodeHelper || offline).decodeAudioData(raw);
          decodedBuffers.set(clip.mediaId, buf);
        } catch {
          decodedBuffers.set(clip.mediaId, null);
        }
      }
    } finally {
      if (decodeHelper && decodeHelper.state !== 'closed') {
        try {
          await decodeHelper.close();
        } catch {}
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
        } catch {}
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
