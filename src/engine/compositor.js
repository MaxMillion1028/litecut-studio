/**
 * Lightweight 2D Canvas Video & Subtitle Compositor.
 * Uses a 3-slot HTMLVideoElement pool so even 50+ clips on the timeline never allocate
 * more than 3 hardware decoders on an M1 MacBook Pro.
 */
export function createCompositor() {
  const POOL_SIZE = 3;
  const videoSlots = Array.from({ length: POOL_SIZE }, () => {
    const el = document.createElement('video');
    el.muted = true; // Audio is routed cleanly via audioEngine so decoders never double-play
    el.playsInline = true;
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    return {
      el,
      mediaId: null,
      assignedKey: null,
      lastAccess: 0,
    };
  });

  const imageCache = new Map(); // mediaId -> HTMLImageElement
  let accessCounter = 1;
  let lastSubtitleBoxes = []; // [{ clipId, x, y, w, h }] in normalized [0..1] canvas coordinates

  function getOrCreateImage(media) {
    if (media.imageElement) return media.imageElement;
    if (imageCache.has(media.id)) return imageCache.get(media.id);
    const img = new Image();
    img.src = media.objectUrl;
    imageCache.set(media.id, img);
    return img;
  }

  function acquireVideoSlot(slotKey, media) {
    accessCounter += 1;
    // 1. Exact key match (same clip role)
    let slot = videoSlots.find((s) => s.assignedKey === slotKey && s.mediaId === media.id);
    if (slot) {
      slot.lastAccess = accessCounter;
      return slot;
    }

    // 2. Idle or least-recently-used slot with same mediaId
    slot = videoSlots
      .filter((s) => s.mediaId === media.id)
      .sort((a, b) => a.lastAccess - b.lastAccess)[0];

    // 3. Otherwise least-recently-used slot overall
    if (!slot) {
      slot = [...videoSlots].sort((a, b) => a.lastAccess - b.lastAccess)[0];
    }

    if (slot.mediaId !== media.id) {
      slot.el.pause();
      slot.el.src = media.objectUrl;
      slot.mediaId = media.id;
    }
    slot.assignedKey = slotKey;
    slot.lastAccess = accessCounter;
    return slot;
  }

  function seekVideoExact(videoEl, targetTimeSec) {
    return new Promise((resolve) => {
      const clamped = Math.max(
        0,
        Number.isFinite(videoEl.duration)
          ? Math.min(Math.max(0, videoEl.duration - 0.01), targetTimeSec)
          : targetTimeSec
      );

      if (videoEl.readyState >= 2 && Math.abs(videoEl.currentTime - clamped) < 0.012) {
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

      const timer = setTimeout(finish, 850);
      videoEl.addEventListener('seeked', finish, { once: true });
      if (videoEl.readyState < 1) {
        videoEl.addEventListener('loadeddata', () => {
          try {
            videoEl.currentTime = clamped;
          } catch {
            finish();
          }
        }, { once: true });
      } else {
        try {
          videoEl.currentTime = clamped;
        } catch {
          finish();
        }
      }
    });
  }

  function drawMediaElement(ctx, sourceEl, sourceW, sourceH, canvasW, canvasH, fitMode = 'contain') {
    if (!sourceW || !sourceH) return;
    const scale =
      fitMode === 'cover'
        ? Math.max(canvasW / sourceW, canvasH / sourceH)
        : Math.min(canvasW / sourceW, canvasH / sourceH);
    const dw = sourceW * scale;
    const dh = sourceH * scale;
    const dx = (canvasW - dw) / 2;
    const dy = (canvasH - dh) / 2;
    ctx.drawImage(sourceEl, dx, dy, dw, dh);
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function hexToRgba(hex, alpha) {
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

  function computeClipTransitionState(clip, timeSec) {
    const elapsed = timeSec - clip.startTime;
    const remaining = clip.startTime + clip.duration - timeSec;
    const tIn = clip.transitionIn || { type: 'none', duration: 0 };
    const tOut = clip.transitionOut || { type: 'none', duration: 0 };

    let alpha = 1;
    let blackOverlay = 0;
    let whiteOverlay = 0;
    let dissolveInProgress = 0; // 0..1 when incoming dissolve active

    if (tIn.type !== 'none' && tIn.duration > 0 && elapsed >= 0 && elapsed < tIn.duration) {
      const p = Math.max(0, Math.min(1, elapsed / tIn.duration));
      if (tIn.type === 'fade') blackOverlay = Math.max(blackOverlay, 1 - p);
      else if (tIn.type === 'dipWhite') whiteOverlay = Math.max(whiteOverlay, 1 - p);
      else if (tIn.type === 'dissolve') {
        alpha *= p;
        dissolveInProgress = p;
      }
    }

    if (tOut.type !== 'none' && tOut.duration > 0 && remaining >= 0 && remaining < tOut.duration) {
      const p = Math.max(0, Math.min(1, remaining / tOut.duration));
      if (tOut.type === 'fade') blackOverlay = Math.max(blackOverlay, 1 - p);
      else if (tOut.type === 'dipWhite') whiteOverlay = Math.max(whiteOverlay, 1 - p);
      else if (tOut.type === 'dissolve') alpha *= p;
    }

    return { alpha, blackOverlay, whiteOverlay, dissolveInProgress };
  }

  /**
   * Finds active visual layers at timeSec across V1 -> V2 (bottom to top),
   * including any butt-cut outgoing clip participating in a Cross Dissolve.
   */
  function collectActiveVisualLayers(timeline, mediaMap, timeSec) {
    const videoTracksBottomUp = [...timeline.tracks]
      .filter((t) => t.type === 'video' && !t.muted)
      .reverse(); // In UI: V2 is above V1; reversed => V1 drawn first, V2 drawn on top!

    const layers = [];
    for (const track of videoTracksBottomUp) {
      const trackClips = timeline.clips
        .filter((c) => c.trackId === track.id && (c.type === 'video' || c.type === 'image'))
        .sort((a, b) => a.startTime - b.startTime);

      for (let i = 0; i < trackClips.length; i++) {
        const clip = trackClips[i];
        if (timeSec < clip.startTime || timeSec >= clip.startTime + clip.duration) continue;
        const media = mediaMap.get(clip.mediaId);
        if (!media) continue;

        const trans = computeClipTransitionState(clip, timeSec);

        // Butt-cut Cross Dissolve support: if this clip has transitionIn='dissolve'
        // and immediately follows a previous clip on the same track, render previous clip tail underneath!
        if (
          clip.transitionIn?.type === 'dissolve' &&
          clip.transitionIn.duration > 0 &&
          timeSec - clip.startTime < clip.transitionIn.duration &&
          i > 0
        ) {
          const prevClip = trackClips[i - 1];
          const prevEnd = prevClip.startTime + prevClip.duration;
          if (Math.abs(prevEnd - clip.startTime) < 0.09) {
            const prevMedia = mediaMap.get(prevClip.mediaId);
            if (prevMedia) {
              const tailOffset = timeSec - prevEnd;
              const prevSourceTime =
                (prevClip.sourceOffset || 0) + prevClip.duration + tailOffset;
              layers.push({
                roleKey: `${prevClip.id}_dissolve_tail`,
                clip: prevClip,
                media: prevMedia,
                sourceTime: Math.min(
                  prevMedia.duration ? Math.max(0, prevMedia.duration - 0.04) : prevSourceTime,
                  prevSourceTime
                ),
                alpha: 1,
                blackOverlay: 0,
                whiteOverlay: 0,
              });
            }
          }
        }

        layers.push({
          roleKey: clip.id,
          clip,
          media,
          sourceTime: (clip.sourceOffset || 0) + (timeSec - clip.startTime),
          ...trans,
        });
      }
    }

    return layers;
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

        const { alpha, blackOverlay } = computeClipTransitionState(clip, timeSec);
        const finalAlpha = Math.max(0, Math.min(1, alpha * (1 - blackOverlay)));
        if (finalAlpha <= 0.005) continue;

        ctx.save();
        ctx.globalAlpha = finalAlpha;

        const fontSize = Math.max(12, (st.fontSize || 58) * scaleFactor);
        const fontWeight = st.fontWeight || 700;
        const fontFamily = st.fontFamily || "'Noto Sans TC', sans-serif";
        ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';

        // Word/character wrap cleanly within 88% canvas width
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

        const padX = 26 * scaleFactor;
        const padY = 16 * scaleFactor;
        const boxW = maxMeasuredW + padX * 2;
        const boxH = lines.length * lineHeight + padY * 2;

        const centerX = Math.max(boxW / 2, Math.min(canvasW - boxW / 2, (st.x ?? 0.5) * canvasW));
        const centerY = Math.max(boxH / 2, Math.min(canvasH - boxH / 2, (st.y ?? 0.86) * canvasH));
        const boxX = centerX - boxW / 2;
        const boxY = centerY - boxH / 2;

        if ((st.bgOpacity ?? 0.45) > 0.01) {
          ctx.fillStyle = hexToRgba(st.bgColor || '#0b0d10', st.bgOpacity ?? 0.45);
          drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 12 * scaleFactor);
          ctx.fill();
        }

        const strokeW = (st.strokeWidth ?? 6) * scaleFactor;
        for (let idx = 0; idx < lines.length; idx++) {
          const ly = boxY + padY + lineHeight * (idx + 0.5);
          if (strokeW > 0.3) {
            ctx.lineJoin = 'round';
            ctx.miterLimit = 2;
            ctx.lineWidth = strokeW;
            ctx.strokeStyle = st.strokeColor || '#101216';
            ctx.strokeText(lines[idx], centerX, ly);
          }
          ctx.fillStyle = st.color || '#ffffff';
          ctx.fillText(lines[idx], centerX, ly);
        }

        // Draw subtle selection frame in preview only (when selectedClipId passed)
        if (selectedClipId && selectedClipId === clip.id) {
          ctx.strokeStyle = 'rgba(245, 166, 35, 0.85)';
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

  function paintResolvedLayers(ctx, layers, timeline, timeSec, canvasW, canvasH, selectedClipId) {
    ctx.fillStyle = '#090a0d';
    ctx.fillRect(0, 0, canvasW, canvasH);

    for (const layer of layers) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, layer.alpha));

      if (layer.media.type === 'image') {
        const img = getOrCreateImage(layer.media);
        if (img.complete && img.naturalWidth > 0) {
          drawMediaElement(
            ctx,
            img,
            img.naturalWidth,
            img.naturalHeight,
            canvasW,
            canvasH,
            layer.clip.fitMode
          );
        }
      } else if (layer.slot && layer.slot.el.readyState >= 2) {
        const v = layer.slot.el;
        drawMediaElement(
          ctx,
          v,
          v.videoWidth || layer.media.width || 1920,
          v.videoHeight || layer.media.height || 1080,
          canvasW,
          canvasH,
          layer.clip.fitMode
        );
      }

      if (layer.blackOverlay > 0.005) {
        ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(1, layer.blackOverlay)})`;
        ctx.fillRect(0, 0, canvasW, canvasH);
      }
      if (layer.whiteOverlay > 0.005) {
        ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, layer.whiteOverlay)})`;
        ctx.fillRect(0, 0, canvasW, canvasH);
      }

      ctx.restore();
    }

    drawSubtitleLayers(ctx, timeline, timeSec, canvasW, canvasH, selectedClipId);
  }

  /**
   * Real-time lightweight preview render (non-blocking).
   */
  function renderPreviewFrame(canvas, timeline, mediaPool, timeSec, isPlaying, selectedClipId) {
    const ctx = canvas.getContext('2d', { alpha: false });
    const mediaMap = new Map(mediaPool.map((m) => [m.id, m]));
    const layers = collectActiveVisualLayers(timeline, mediaMap, timeSec);
    const activeSlotSet = new Set();

    for (const layer of layers) {
      if (layer.media.type === 'video') {
        const slot = acquireVideoSlot(layer.roleKey, layer.media);
        layer.slot = slot;
        activeSlotSet.add(slot);
        const v = slot.el;
        const target = Math.max(0, layer.sourceTime);

        if (isPlaying) {
          if (Math.abs(v.currentTime - target) > 0.24) {
            try {
              v.currentTime = target;
            } catch {
              // ignore transient seek error before metadata
            }
          }
          if (v.paused) {
            v.play().catch(() => {});
          }
        } else {
          if (!v.paused) v.pause();
          if (Math.abs(v.currentTime - target) > 0.03) {
            try {
              v.currentTime = target;
            } catch {
              // ignore
            }
          }
        }
      }
    }

    // Pause unused pooled decoders immediately to save M1 CPU/battery
    for (const slot of videoSlots) {
      if (!activeSlotSet.has(slot) && !slot.el.paused) {
        slot.el.pause();
      }
    }

    paintResolvedLayers(ctx, layers, timeline, timeSec, canvas.width, canvas.height, selectedClipId);
  }

  /**
   * Frame-accurate async render for offline YouTube MP4 export (never drops frames or selection boxes).
   */
  async function renderExportFrameAtTime(canvas, timeline, mediaPool, timeSec) {
    const ctx = canvas.getContext('2d', { alpha: false });
    const mediaMap = new Map(mediaPool.map((m) => [m.id, m]));
    const layers = collectActiveVisualLayers(timeline, mediaMap, timeSec);

    // Pause all preview playback first
    for (const slot of videoSlots) {
      if (!slot.el.paused) slot.el.pause();
    }

    await Promise.all(
      layers.map(async (layer) => {
        if (layer.media.type === 'video') {
          const slot = acquireVideoSlot(layer.roleKey, layer.media);
          layer.slot = slot;
          await seekVideoExact(slot.el, Math.max(0, layer.sourceTime));
        } else if (layer.media.type === 'image') {
          const img = getOrCreateImage(layer.media);
          if (!img.complete) {
            await new Promise((res) => {
              img.onload = res;
              img.onerror = res;
            });
          }
        }
      })
    );

    paintResolvedLayers(ctx, layers, timeline, timeSec, canvas.width, canvas.height, null);
  }

  function pauseAll() {
    for (const slot of videoSlots) {
      if (!slot.el.paused) slot.el.pause();
    }
  }

  function hitTestSubtitle(normX, normY) {
    // Check topmost subtitle box first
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
    pauseAll,
    hitTestSubtitle,
  };
}
