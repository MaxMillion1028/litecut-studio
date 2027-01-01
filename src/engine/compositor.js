import { ADJACENT_EPSILON } from '../core/timelineOps.js';

export const TRANSITION_CATALOG = [
  { value: 'none', label: '無轉場 (硬切 Hard Cut)', short: '' },
  { value: 'dissolve', label: '交叉溶解 (Cross Dissolve)', short: '溶解' },
  { value: 'fade', label: '黑場淡化 (Dip to Black)', short: '黑場' },
  { value: 'dipWhite', label: '白場閃白 (Dip to White)', short: '閃白' },
  { value: 'slideLeft', label: '向左推入 (Push Left)', short: '左推' },
  { value: 'slideUp', label: '向上推入 (Push Up)', short: '上推' },
  { value: 'wipeLeft', label: '向左擦拭劃像 (Wipe Left)', short: '左劃' },
  { value: 'wipeRight', label: '向右擦拭劃像 (Wipe Right)', short: '右劃' },
  { value: 'wipeDown', label: '向下簾幕劃像 (Wipe Down)', short: '下劃' },
  { value: 'zoomIn', label: '縮放衝擊 (Zoom Impact)', short: '縮放' },
  { value: 'irisCircle', label: '圓形光圈開合 (Circle Iris)', short: '光圈' },
];

export function getTransitionShortLabel(type) {
  return TRANSITION_CATALOG.find((t) => t.value === type)?.short || '轉場';
}

function smoothstep(x) {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

function hexToRgba(hex, alpha = 1) {
  const clean = (hex || '#000000').replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16) || 0;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
}

function ensureOffscreenMediaHost() {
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

/**
 * Studio 2D Canvas Video, Transition, Crop & Subtitle Compositor.
 * - Preserves identical roleKey (clip.id) before, during, and after transitions so decoders NEVER
 *   force a reassigned seek-freeze at transition boundaries!
 * - Pre-warms upcoming video clips 1.8s ahead of cuts/transitions so incoming frames are already
 *   hardware-decoded in GPU memory before the transition starts.
 */
export function createCompositor() {
  const POOL_SIZE = 5;
  const domHost = ensureOffscreenMediaHost();

  const videoSlots = Array.from({ length: POOL_SIZE }, () => {
    const el = document.createElement('video');
    el.muted = true;
    el.playsInline = true;
    el.preload = 'auto';
    if (domHost) domHost.appendChild(el);

    const slot = {
      el,
      mediaId: null,
      assignedKey: null,
      targetSourceTime: 0,
      isPrewarmed: false,
      lastAccess: 0,
      lastSeekGen: -1,
      lastSeekWallMs: 0,
      pendingScrubTime: null,
      audioSourceNode: null,
      audioGainNode: null,
    };

    el.addEventListener('seeked', () => {
      if (slot.pendingScrubTime !== null && !el.seeking) {
        const nextT = slot.pendingScrubTime;
        slot.pendingScrubTime = null;
        if (Math.abs(el.currentTime - nextT) > 0.03) {
          try {
            el.currentTime = nextT;
          } catch {
            // ignore
          }
        }
      }
    });

    return slot;
  });

  const imageCache = new Map();
  let accessCounter = 1;
  let lastSubtitleBoxes = [];

  function getOrCreateImage(media) {
    if (media.imageElement) return media.imageElement;
    if (imageCache.has(media.id)) return imageCache.get(media.id);
    const img = new Image();
    img.src = media.objectUrl;
    imageCache.set(media.id, img);
    return img;
  }

  function acquireVideoSlot(slotKey, media, protectedSlots = null) {
    accessCounter += 1;
    // 1. Exact clip match (preserves pre-warmed or already-playing decoder with zero seek!)
    let slot = videoSlots.find((s) => s.assignedKey === slotKey && s.mediaId === media.id);
    if (slot) {
      slot.lastAccess = accessCounter;
      return { slot, reassigned: false };
    }

    const candidates = protectedSlots
      ? videoSlots.filter((s) => !protectedSlots.has(s))
      : videoSlots;
    const pool = candidates.length > 0 ? candidates : videoSlots;

    slot = pool
      .filter((s) => s.mediaId === media.id)
      .sort((a, b) => a.lastAccess - b.lastAccess)[0];

    if (!slot) {
      slot = [...pool].sort((a, b) => a.lastAccess - b.lastAccess)[0];
    }

    if (slot.mediaId !== media.id) {
      slot.el.pause();
      slot.pendingScrubTime = null;
      slot.el.src = media.objectUrl;
      slot.mediaId = media.id;
    }
    slot.assignedKey = slotKey;
    slot.isPrewarmed = false;
    slot.lastAccess = accessCounter;
    return { slot, reassigned: true };
  }

  function syncVideoSlotPlayback(
    slot,
    rawTargetTime,
    isPlaying,
    seekGeneration,
    reassigned,
    holdFreeze = false
  ) {
    const v = slot.el;
    const maxDur =
      Number.isFinite(v.duration) && v.duration > 0.05 ? v.duration - 0.035 : Infinity;
    const clamped = Math.max(0, Math.min(maxDur, rawTargetTime));
    slot.targetSourceTime = clamped;

    const atBoundaryHold =
      holdFreeze || rawTargetTime < -0.005 || (Number.isFinite(maxDur) && rawTargetTime >= maxDur);

    if (isPlaying && !atBoundaryHold) {
      slot.pendingScrubTime = null;
      const now = performance.now();
      const explicitSeek =
        (slot.lastSeekGen !== seekGeneration || reassigned) && !slot.isPrewarmed;

      if (slot.isPrewarmed) {
        // Already pre-seeked to start frame ahead of transition! Just clear flag and hit play()!
        slot.isPrewarmed = false;
        slot.lastSeekGen = seekGeneration;
        slot.lastSeekWallMs = now;
        if (Math.abs(v.currentTime - clamped) > 0.16 && !v.seeking) {
          try {
            v.currentTime = clamped;
          } catch {
            // ignore
          }
        }
      } else if (explicitSeek) {
        slot.lastSeekGen = seekGeneration;
        slot.lastSeekWallMs = now;
        if (Math.abs(v.currentTime - clamped) > 0.07) {
          try {
            v.currentTime = clamped;
          } catch {
            // ignore
          }
        }
      } else if (
        !v.seeking &&
        v.readyState >= 2 &&
        now - slot.lastSeekWallMs > 950 &&
        Math.abs(v.currentTime - clamped) > 0.85
      ) {
        slot.lastSeekWallMs = now;
        try {
          v.currentTime = clamped;
        } catch {
          // ignore
        }
      }

      if (v.paused && v.readyState >= 1) {
        v.play().catch(() => {});
      }
    } else {
      // Paused OR holding boundary freeze-frame during transition pre-roll / post-roll
      if (!v.paused) v.pause();
      slot.lastSeekGen = seekGeneration;
      if (Math.abs(v.currentTime - clamped) > 0.03) {
        if (v.seeking) {
          slot.pendingScrubTime = clamped;
        } else {
          try {
            v.currentTime = clamped;
          } catch {
            // ignore
          }
        }
      }
    }
  }

  /**
   * Lookahead 1.8s during playback to pre-load and pre-decode upcoming video clips
   * onto idle video slots BEFORE a cut or transition begins!
   */
  function prewarmUpcomingVideoClips(timeline, mediaMap, timeSec, activeSlotSet, seekGeneration) {
    const lookaheadHorizon = timeSec + 1.8;
    for (const track of timeline.tracks) {
      if (track.type !== 'video' || track.muted) continue;
      for (const clip of timeline.clips) {
        if (clip.trackId !== track.id || clip.type !== 'video') continue;
        const dIn =
          clip.transitionIn?.type && clip.transitionIn.type !== 'none'
            ? clip.transitionIn.duration || 0.6
            : 0;
        const effectiveEntry = clip.startTime - dIn;
        if (effectiveEntry > timeSec && effectiveEntry <= lookaheadHorizon) {
          const media = mediaMap.get(clip.mediaId);
          if (!media) continue;

          // Check if already warm in a slot
          let existing = videoSlots.find(
            (s) => s.assignedKey === clip.id && s.mediaId === media.id
          );
          if (!existing) {
            const { slot } = acquireVideoSlot(clip.id, media, activeSlotSet);
            if (activeSlotSet.has(slot)) continue;
            existing = slot;
          }
          if (activeSlotSet.has(existing)) continue;

          const startOffset = Math.max(0, (clip.sourceOffset || 0) - dIn);
          if (!existing.el.paused) existing.el.pause();
          if (!existing.isPrewarmed || Math.abs(existing.el.currentTime - startOffset) > 0.1) {
            try {
              existing.el.currentTime = startOffset;
              existing.isPrewarmed = true;
              existing.lastSeekGen = seekGeneration;
            } catch {
              // metadata still loading; will warm on next tick
            }
          }
          activeSlotSet.add(existing); // Protect pre-warmed slot from eviction
        }
      }
    }
  }

  function seekVideoExact(videoEl, targetTimeSec) {
    return new Promise((resolve) => {
      const clamped = Math.max(
        0,
        Number.isFinite(videoEl.duration) && videoEl.duration > 0.03
          ? Math.min(videoEl.duration - 0.02, targetTimeSec)
          : targetTimeSec
      );

      if (
        videoEl.readyState >= 2 &&
        !videoEl.seeking &&
        Math.abs(videoEl.currentTime - clamped) < 0.014
      ) {
        resolve();
        return;
      }

      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        videoEl.removeEventListener('seeked', finish);
        videoEl.removeEventListener('loadeddata', finish);
        clearTimeout(timer);
        resolve();
      };

      const timer = setTimeout(finish, 900);
      videoEl.addEventListener('seeked', finish, { once: true });
      if (videoEl.readyState < 1) {
        videoEl.addEventListener(
          'loadeddata',
          () => {
            try {
              videoEl.currentTime = clamped;
            } catch {
              finish();
            }
          },
          { once: true }
        );
      } else {
        try {
          videoEl.currentTime = clamped;
        } catch {
          finish();
        }
      }
    });
  }

  function drawMediaItemToCtx(ctx, item, canvasW, canvasH) {
    if (!item || !item.media) return;
    const fitMode = item.clip.fitMode || 'contain';
    const crop = item.clip.crop || { top: 0, bottom: 0, left: 0, right: 0 };

    if (item.media.type === 'image') {
      const img = getOrCreateImage(item.media);
      if (!img.complete || !img.naturalWidth) return;
      drawFittedWithCrop(ctx, img, img.naturalWidth, img.naturalHeight, canvasW, canvasH, fitMode, crop);
    } else if (item.slot && item.slot.el.readyState >= 2) {
      const v = item.slot.el;
      drawFittedWithCrop(
        ctx,
        v,
        v.videoWidth || item.media.width || 1920,
        v.videoHeight || item.media.height || 1080,
        canvasW,
        canvasH,
        fitMode,
        crop
      );
    }
  }

  function drawFittedWithCrop(ctx, el, sw, sh, cw, ch, fitMode, crop) {
    if (!sw || !sh) return;
    const cL = Math.max(0, Math.min(0.45, (crop?.left || 0) / 100));
    const cR = Math.max(0, Math.min(0.45, (crop?.right || 0) / 100));
    const cT = Math.max(0, Math.min(0.45, (crop?.top || 0) / 100));
    const cB = Math.max(0, Math.min(0.45, (crop?.bottom || 0) / 100));

    const sx = sw * cL;
    const sy = sh * cT;
    const sWidth = Math.max(4, sw * (1 - cL - cR));
    const sHeight = Math.max(4, sh * (1 - cT - cB));

    const scale =
      fitMode === 'cover' ? Math.max(cw / sWidth, ch / sHeight) : Math.min(cw / sWidth, ch / sHeight);
    const dw = sWidth * scale;
    const dh = sHeight * scale;
    ctx.drawImage(el, sx, sy, sWidth, sHeight, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
  }

  function renderTransitionEffect(ctx, type, rawP, drawA, drawB, W, H, isOverlayTrack = false) {
    const p = smoothstep(rawP);

    if (type === 'fade' || type === 'dipWhite') {
      const dipColor = type === 'dipWhite' ? '255, 255, 255' : '0, 0, 0';
      if (rawP < 0.5) {
        const k = smoothstep(rawP * 2);
        ctx.save();
        if (!(isOverlayTrack && !drawA.isReal)) {
          drawA(1);
          ctx.fillStyle = `rgba(${dipColor}, ${k})`;
          ctx.fillRect(0, 0, W, H);
        }
        ctx.restore();
      } else {
        const k = smoothstep((rawP - 0.5) * 2);
        ctx.save();
        if (!(isOverlayTrack && !drawB.isReal)) {
          drawB(1);
          ctx.fillStyle = `rgba(${dipColor}, ${1 - k})`;
          ctx.fillRect(0, 0, W, H);
        }
        ctx.restore();
      }
      return;
    }

    if (type === 'dissolve') {
      if (drawA.isReal) drawA(1 - (drawB.isReal ? 0 : p));
      if (drawB.isReal) drawB(p);
      return;
    }

    if (type === 'slideLeft') {
      if (drawA.isReal) {
        ctx.save();
        ctx.translate(Math.round(-p * W), 0);
        drawA(1);
        ctx.restore();
      }
      if (drawB.isReal) {
        ctx.save();
        ctx.translate(Math.round((1 - p) * W), 0);
        drawB(1);
        ctx.restore();
      }
      return;
    }

    if (type === 'slideUp') {
      if (drawA.isReal) {
        ctx.save();
        ctx.translate(0, Math.round(-p * H));
        drawA(1);
        ctx.restore();
      }
      if (drawB.isReal) {
        ctx.save();
        ctx.translate(0, Math.round((1 - p) * H));
        drawB(1);
        ctx.restore();
      }
      return;
    }

    if (type === 'wipeLeft') {
      if (drawA.isReal) drawA(1);
      if (drawB.isReal) {
        const edgeX = W * (1 - p);
        ctx.save();
        ctx.beginPath();
        ctx.rect(edgeX, 0, W - edgeX, H);
        ctx.clip();
        drawB(1);
        ctx.restore();
        ctx.save();
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.fillRect(edgeX - 1.5, 0, 3, H);
        ctx.restore();
      } else if (drawA.isReal) {
        ctx.save();
        ctx.fillStyle = '#090a0d';
        ctx.fillRect(W * (1 - p), 0, W * p, H);
        ctx.restore();
      }
      return;
    }

    if (type === 'wipeRight') {
      if (drawA.isReal) drawA(1);
      if (drawB.isReal) {
        const wipeW = W * p;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, wipeW, H);
        ctx.clip();
        drawB(1);
        ctx.restore();
        ctx.save();
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.fillRect(wipeW - 1.5, 0, 3, H);
        ctx.restore();
      } else if (drawA.isReal) {
        ctx.save();
        ctx.fillStyle = '#090a0d';
        ctx.fillRect(0, 0, W * p, H);
        ctx.restore();
      }
      return;
    }

    if (type === 'wipeDown') {
      if (drawA.isReal) drawA(1);
      if (drawB.isReal) {
        const wipeH = H * p;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, W, wipeH);
        ctx.clip();
        drawB(1);
        ctx.restore();
        ctx.save();
        ctx.fillStyle = 'rgba(255,255,255,0.3)';
        ctx.fillRect(0, wipeH - 1.5, W, 3);
        ctx.restore();
      } else if (drawA.isReal) {
        ctx.save();
        ctx.fillStyle = '#090a0d';
        ctx.fillRect(0, 0, W, H * p);
        ctx.restore();
      }
      return;
    }

    if (type === 'zoomIn') {
      if (drawA.isReal) {
        const scaleA = 1 + 0.42 * p;
        ctx.save();
        ctx.translate(W / 2, H / 2);
        ctx.scale(scaleA, scaleA);
        ctx.translate(-W / 2, -H / 2);
        drawA(1 - p);
        ctx.restore();
      }
      if (drawB.isReal) {
        const scaleB = 0.76 + 0.24 * p;
        ctx.save();
        ctx.translate(W / 2, H / 2);
        ctx.scale(scaleB, scaleB);
        ctx.translate(-W / 2, -H / 2);
        drawB(p);
        ctx.restore();
      }
      return;
    }

    if (type === 'irisCircle') {
      const maxR = Math.hypot(W / 2, H / 2) * 1.04;
      if (drawA.isReal && drawB.isReal) {
        drawA(1);
        ctx.save();
        ctx.beginPath();
        ctx.arc(W / 2, H / 2, Math.max(1, p * maxR), 0, Math.PI * 2);
        ctx.clip();
        drawB(1);
        ctx.restore();
      } else if (drawB.isReal) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(W / 2, H / 2, Math.max(1, p * maxR), 0, Math.PI * 2);
        ctx.clip();
        drawB(1);
        ctx.restore();
      } else if (drawA.isReal) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(W / 2, H / 2, Math.max(1, (1 - p) * maxR), 0, Math.PI * 2);
        ctx.clip();
        drawA(1);
        ctx.restore();
      }
      return;
    }

    if (drawB.isReal) drawB(1);
    else if (drawA.isReal) drawA(1);
  }

  function resolveVisualTrackOperations(timeline, mediaMap, timeSec) {
    const videoTracksBottomUp = [...timeline.tracks]
      .filter((t) => t.type === 'video' && !t.muted)
      .reverse();

    const ops = [];

    videoTracksBottomUp.forEach((track, trackIdx) => {
      const isOverlayTrack = trackIdx > 0;
      const clips = timeline.clips
        .filter((c) => c.trackId === track.id && (c.type === 'video' || c.type === 'image'))
        .sort((a, b) => a.startTime - b.startTime);

      if (clips.length === 0) return;

      for (let i = 0; i + 1 < clips.length; i++) {
        const left = clips[i];
        const right = clips[i + 1];
        const leftEnd = left.startTime + left.duration;
        if (Math.abs(leftEnd - right.startTime) > ADJACENT_EPSILON) continue;

        const outType = left.transitionOut?.type || 'none';
        const inType = right.transitionIn?.type || 'none';
        const transType = inType !== 'none' ? inType : outType;
        if (transType === 'none') continue;

        const cutTime = right.startTime;
        const dOut = Math.min(
          left.duration * 0.85,
          Math.max(
            0.1,
            (outType !== 'none' ? left.transitionOut?.duration : right.transitionIn?.duration) || 0.6
          )
        );
        const dIn = Math.min(
          right.duration * 0.85,
          Math.max(
            0.1,
            (inType !== 'none' ? right.transitionIn?.duration : left.transitionOut?.duration) || 0.6
          )
        );

        const winStart = cutTime - dOut;
        const winEnd = cutTime + dIn;

        if (timeSec >= winStart && timeSec < winEnd) {
          const mediaA = mediaMap.get(left.mediaId);
          const mediaB = mediaMap.get(right.mediaId);
          if (!mediaA && !mediaB) return;

          const rawP =
            timeSec <= cutTime
              ? 0.5 * ((timeSec - winStart) / dOut)
              : 0.5 + 0.5 * ((timeSec - cutTime) / dIn);

          const rawTimeA = (left.sourceOffset || 0) + (timeSec - left.startTime);
          const rawTimeB = (right.sourceOffset || 0) + (timeSec - right.startTime);

          // IMPORTANT: Use exact clip.id as roleKey so decoders continue seamlessly without reassign seek!
          ops.push({
            kind: 'transition',
            transType,
            rawP: Math.max(0, Math.min(1, rawP)),
            isOverlayTrack,
            itemA: mediaA
              ? {
                  roleKey: left.id,
                  clip: left,
                  media: mediaA,
                  rawSourceTime: rawTimeA,
                }
              : null,
            itemB: mediaB
              ? {
                  roleKey: right.id,
                  clip: right,
                  media: mediaB,
                  rawSourceTime: rawTimeB,
                }
              : null,
          });
          return;
        }
      }

      const activeIdx = clips.findIndex(
        (c) => timeSec >= c.startTime && timeSec < c.startTime + c.duration
      );
      if (activeIdx === -1) return;

      const clip = clips[activeIdx];
      const media = mediaMap.get(clip.mediaId);
      if (!media) return;

      const item = {
        roleKey: clip.id,
        clip,
        media,
        rawSourceTime: (clip.sourceOffset || 0) + (timeSec - clip.startTime),
      };

      const hasAdjacentLeft =
        activeIdx > 0 &&
        Math.abs(clips[activeIdx - 1].startTime + clips[activeIdx - 1].duration - clip.startTime) <=
          ADJACENT_EPSILON;
      const hasAdjacentRight =
        activeIdx + 1 < clips.length &&
        Math.abs(clip.startTime + clip.duration - clips[activeIdx + 1].startTime) <=
          ADJACENT_EPSILON;

      const elapsed = timeSec - clip.startTime;
      const remaining = clip.startTime + clip.duration - timeSec;

      if (
        !hasAdjacentLeft &&
        clip.transitionIn?.type &&
        clip.transitionIn.type !== 'none' &&
        (clip.transitionIn.duration || 0) > 0 &&
        elapsed < clip.transitionIn.duration
      ) {
        const dIn = Math.min(clip.duration * 0.9, clip.transitionIn.duration);
        ops.push({
          kind: 'transition',
          transType: clip.transitionIn.type,
          rawP: Math.max(0, Math.min(1, elapsed / dIn)),
          isOverlayTrack,
          itemA: null,
          itemB: item,
        });
        return;
      }

      if (
        !hasAdjacentRight &&
        clip.transitionOut?.type &&
        clip.transitionOut.type !== 'none' &&
        (clip.transitionOut.duration || 0) > 0 &&
        remaining < clip.transitionOut.duration
      ) {
        const dOut = Math.min(clip.duration * 0.9, clip.transitionOut.duration);
        ops.push({
          kind: 'transition',
          transType: clip.transitionOut.type,
          rawP: Math.max(0, Math.min(1, 1 - remaining / dOut)),
          isOverlayTrack,
          itemA: item,
          itemB: null,
        });
        return;
      }

      ops.push({
        kind: 'single',
        item,
      });
    });

    return ops;
  }

  function drawSubtitleLayers(ctx, timeline, timeSec, canvasW, canvasH, selectedClipId = null) {
    const scaleFactor = canvasW / 1920;
    const subTracksBottomUp = [...timeline.tracks]
      .filter((t) => t.type === 'subtitle' && !t.muted)
      .reverse();

    const boxes = [];

    for (const track of subTracksBottomUp) {
      const activeSubs = timeline.clips.filter(
        (c) =>
          c.trackId === track.id &&
          c.type === 'subtitle' &&
          timeSec >= c.startTime &&
          timeSec < c.startTime + c.duration
      );

      for (const clip of activeSubs) {
        const st = clip.subtitleStyle || {};
        const rawText = (st.text ?? '').toString();
        if (!rawText.trim()) continue;

        const elapsed = timeSec - clip.startTime;
        const remaining = clip.startTime + clip.duration - timeSec;
        let alpha = 1;
        if (
          clip.transitionIn?.type !== 'none' &&
          clip.transitionIn?.duration > 0 &&
          elapsed < clip.transitionIn.duration
        ) {
          alpha *= Math.max(0, Math.min(1, elapsed / clip.transitionIn.duration));
        }
        if (
          clip.transitionOut?.type !== 'none' &&
          clip.transitionOut?.duration > 0 &&
          remaining < clip.transitionOut.duration
        ) {
          alpha *= Math.max(0, Math.min(1, remaining / clip.transitionOut.duration));
        }
        if (alpha <= 0.005) continue;

        ctx.save();
        ctx.globalAlpha = alpha;

        const fontSize = Math.max(11, (st.fontSize || 60) * scaleFactor);
        const fontWeight = st.fontWeight || 700;
        const fontFamily = st.fontFamily || "'Noto Sans TC', sans-serif";
        ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';

        const maxLineWidth = canvasW * 0.88;
        const paragraphs = rawText.split('\n');
        const lines = [];
        for (const para of paragraphs) {
          if (!para) {
            lines.push('');
            continue;
          }
          let line = '';
          for (const ch of para) {
            const testLine = line + ch;
            if (ctx.measureText(testLine).width > maxLineWidth && line.length > 0) {
              lines.push(line);
              line = ch;
            } else {
              line = testLine;
            }
          }
          lines.push(line);
        }

        const lineHeight = fontSize * 1.32;
        let maxMeasuredW = 40 * scaleFactor;
        for (const l of lines) {
          const w = ctx.measureText(l).width;
          if (w > maxMeasuredW) maxMeasuredW = w;
        }

        const padX = 20 * scaleFactor;
        const padY = 12 * scaleFactor;
        const boxW = maxMeasuredW + padX * 2;
        const boxH = lines.length * lineHeight + padY * 2;

        const centerX = Math.max(boxW / 2, Math.min(canvasW - boxW / 2, (st.x ?? 0.5) * canvasW));
        const centerY = Math.max(boxH / 2, Math.min(canvasH - boxH / 2, (st.y ?? 0.86) * canvasH));
        const boxX = centerX - boxW / 2;
        const boxY = centerY - boxH / 2;

        const strokeOn = st.strokeEnabled !== false && (st.strokeWidth ?? 7) > 0;
        const strokeW = strokeOn ? (st.strokeWidth ?? 7) * scaleFactor : 0;

        const shadowOn = Boolean(st.shadowEnabled);
        const shadowRgba = shadowOn
          ? hexToRgba(st.shadowColor || '#000000', st.shadowOpacity ?? 0.72)
          : 'transparent';
        const shadowBlurPx = shadowOn ? Math.max(0, (st.shadowBlur ?? 8) * scaleFactor) : 0;
        const shadowOffXPx = shadowOn ? (st.shadowOffsetX ?? 3) * scaleFactor : 0;
        const shadowOffYPx = shadowOn ? (st.shadowOffsetY ?? 4) * scaleFactor : 0;

        for (let idx = 0; idx < lines.length; idx++) {
          const ly = boxY + padY + lineHeight * (idx + 0.5);

          if (strokeOn && strokeW > 0.25) {
            // Cast outer drop shadow behind the stroke pass so shadow never muddies inner fill!
            ctx.shadowColor = shadowRgba;
            ctx.shadowBlur = shadowBlurPx;
            ctx.shadowOffsetX = shadowOffXPx;
            ctx.shadowOffsetY = shadowOffYPx;

            ctx.lineJoin = 'round';
            ctx.miterLimit = 2;
            ctx.lineWidth = strokeW;
            ctx.strokeStyle = st.strokeColor || '#101216';
            ctx.strokeText(lines[idx], centerX, ly);

            // Clear shadow before crisp fill pass
            ctx.shadowColor = 'transparent';
            ctx.shadowBlur = 0;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 0;

            ctx.fillStyle = st.color || '#ffffff';
            ctx.fillText(lines[idx], centerX, ly);
          } else {
            // Stroke is OFF: cast drop shadow directly behind fillText
            ctx.shadowColor = shadowRgba;
            ctx.shadowBlur = shadowBlurPx;
            ctx.shadowOffsetX = shadowOffXPx;
            ctx.shadowOffsetY = shadowOffYPx;

            ctx.fillStyle = st.color || '#ffffff';
            ctx.fillText(lines[idx], centerX, ly);

            ctx.shadowColor = 'transparent';
            ctx.shadowBlur = 0;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 0;
          }
        }

        if (selectedClipId && selectedClipId === clip.id) {
          ctx.strokeStyle = 'rgba(245, 166, 35, 0.88)';
          ctx.lineWidth = Math.max(1.5, 2 * scaleFactor);
          ctx.setLineDash([6 * scaleFactor, 4 * scaleFactor]);
          ctx.strokeRect(boxX - 4, boxY - 4, boxW + 8, boxH + 8);
          ctx.setLineDash([]);
        }

        ctx.restore();

        boxes.push({
          clipId: clip.id,
          x: boxX / canvasW,
          y: boxY / canvasH,
          w: boxW / canvasW,
          h: boxH / canvasH,
        });
      }
    }

    lastSubtitleBoxes = boxes;
  }

  function paintOperations(ctx, ops, timeline, timeSec, canvasW, canvasH, selectedClipId) {
    ctx.fillStyle = '#090a0d';
    ctx.fillRect(0, 0, canvasW, canvasH);

    for (const op of ops) {
      if (op.kind === 'single') {
        drawMediaItemToCtx(ctx, op.item, canvasW, canvasH);
      } else if (op.kind === 'transition') {
        const makeDrawer = (item) => {
          const fn = (alpha = 1) => {
            if (!item || alpha <= 0.002) return;
            ctx.save();
            ctx.globalAlpha *= Math.max(0, Math.min(1, alpha));
            drawMediaItemToCtx(ctx, item, canvasW, canvasH);
            ctx.restore();
          };
          fn.isReal = Boolean(item);
          return fn;
        };

        renderTransitionEffect(
          ctx,
          op.transType,
          op.rawP,
          makeDrawer(op.itemA),
          makeDrawer(op.itemB),
          canvasW,
          canvasH,
          op.isOverlayTrack
        );
      }
    }

    drawSubtitleLayers(ctx, timeline, timeSec, canvasW, canvasH, selectedClipId);
  }

  let activePlayingSlotsCache = [];

  function renderPreviewFrame(
    canvas,
    timeline,
    mediaPool,
    timeSec,
    isPlaying,
    selectedClipId,
    seekGeneration = 0
  ) {
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.imageSmoothingEnabled = !isPlaying || canvas.width >= 1280;

    const mediaMap = new Map(mediaPool.map((m) => [m.id, m]));
    const ops = resolveVisualTrackOperations(timeline, mediaMap, timeSec);
    const inTransition = ops.some((op) => op.kind === 'transition');

    const activeSlotSet = new Set();
    const bindItem = (item) => {
      if (!item || item.media.type !== 'video') return;
      const { slot, reassigned } = acquireVideoSlot(item.roleKey, item.media, activeSlotSet);
      item.slot = slot;
      activeSlotSet.add(slot);
      syncVideoSlotPlayback(slot, item.rawSourceTime, isPlaying, seekGeneration, reassigned);
    };

    for (const op of ops) {
      if (op.kind === 'single') {
        bindItem(op.item);
      } else {
        bindItem(op.itemA);
        bindItem(op.itemB);
      }
    }

    activePlayingSlotsCache = Array.from(activeSlotSet);

    // Pre-warm upcoming video clips 1.8s ahead so transitions enter with 0ms decode lag!
    if (isPlaying) {
      prewarmUpcomingVideoClips(timeline, mediaMap, timeSec, activeSlotSet, seekGeneration);
    }

    for (const slot of videoSlots) {
      if (!activeSlotSet.has(slot)) {
        if (!slot.el.paused) slot.el.pause();
        slot.el.muted = true;
        slot.isPrewarmed = false;
      }
    }

    paintOperations(ctx, ops, timeline, timeSec, canvas.width, canvas.height, selectedClipId);
    return { inTransition };
  }

  // Dedicated isolated export decoders so exporting NEVER touches or wedges live preview decoders!
  const exportSlots = [];

  function acquireExportSlot(roleKey, media, protectedSet) {
    let slot = exportSlots.find((s) => s.assignedKey === roleKey && s.mediaId === media.id);
    if (slot) return slot;

    slot = exportSlots.find((s) => !protectedSet.has(s) && s.mediaId === media.id);
    if (!slot && exportSlots.length < 4) {
      const el = document.createElement('video');
      el.muted = true;
      el.playsInline = true;
      el.preload = 'auto';
      if (domHost) domHost.appendChild(el);
      slot = { el, mediaId: null, assignedKey: null };
      exportSlots.push(slot);
    }
    if (!slot) {
      slot = exportSlots.find((s) => !protectedSet.has(s)) || exportSlots[0];
    }

    if (slot.mediaId !== media.id) {
      slot.el.pause();
      slot.el.src = media.objectUrl;
      slot.mediaId = media.id;
    }
    slot.assignedKey = roleKey;
    return slot;
  }

  function disposeExportDecoders() {
    while (exportSlots.length > 0) {
      const s = exportSlots.pop();
      try {
        s.el.pause();
        s.el.removeAttribute('src');
        s.el.load();
        s.el.remove();
      } catch {
        // ignore
      }
    }
  }

  async function renderExportFrameAtTime(canvas, timeline, mediaPool, timeSec) {
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const mediaMap = new Map(mediaPool.map((m) => [m.id, m]));
    const ops = resolveVisualTrackOperations(timeline, mediaMap, timeSec);

    const itemsToSeek = [];
    for (const op of ops) {
      if (op.kind === 'single') itemsToSeek.push(op.item);
      else {
        if (op.itemA) itemsToSeek.push(op.itemA);
        if (op.itemB) itemsToSeek.push(op.itemB);
      }
    }

    const protectedSlots = new Set();
    for (const item of itemsToSeek) {
      if (item.media.type === 'video') {
        const slot = acquireExportSlot(item.roleKey, item.media, protectedSlots);
        item.slot = slot;
        protectedSlots.add(slot);
      }
    }

    await Promise.all(
      itemsToSeek.map(async (item) => {
        if (item.media.type === 'video' && item.slot) {
          await seekVideoExact(item.slot.el, Math.max(0, item.rawSourceTime));
        } else if (item.media.type === 'image') {
          const img = getOrCreateImage(item.media);
          if (!img.complete) {
            await new Promise((res) => {
              img.onload = res;
              img.onerror = res;
            });
          }
        }
      })
    );

    paintOperations(ctx, ops, timeline, timeSec, canvas.width, canvas.height, null);
  }

  function pauseAll() {
    activePlayingSlotsCache = [];
    for (const slot of videoSlots) {
      if (!slot.el.paused) slot.el.pause();
      slot.el.muted = true;
      slot.isPrewarmed = false;
    }
  }

  function getActiveVideoSlots() {
    return activePlayingSlotsCache;
  }

  function getAllVideoSlots() {
    return videoSlots;
  }

  function hitTestSubtitle(normX, normY) {
    for (let i = lastSubtitleBoxes.length - 1; i >= 0; i--) {
      const b = lastSubtitleBoxes[i];
      if (normX >= b.x && normX <= b.x + b.w && normY >= b.y && normY <= b.y + b.h) {
        return b.clipId;
      }
    }
    return null;
  }

  return {
    renderPreviewFrame,
    renderExportFrameAtTime,
    disposeExportDecoders,
    pauseAll,
    getActiveVideoSlots,
    getAllVideoSlots,
    hitTestSubtitle,
  };
}
