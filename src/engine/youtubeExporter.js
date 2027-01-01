import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { getProjectDuration } from '../core/timelineOps.js';

export const YOUTUBE_PRESETS = {
  '1080p': {
    id: '1080p',
    label: 'YouTube 1080p Full HD (建議標準)',
    width: 1920,
    height: 1080,
    fps: 30,
    videoBitrate: 8_000_000,
    audioBitrate: 192_000,
  },
  '720p': {
    id: '720p',
    label: 'YouTube 720p HD (檔案較小・匯出最快)',
    width: 1280,
    height: 720,
    fps: 30,
    videoBitrate: 4_500_000,
    audioBitrate: 192_000,
  },
};

const BT709_COLOR_SPACE = {
  primaries: 'bt709',
  transfer: 'bt709',
  matrix: 'bt709',
  fullRange: false,
};

// Standard 2-byte ISO/IEC 14496-3 AudioSpecificConfig for AAC-LC 48000 Hz Stereo
const AAC_48K_STEREO_ASC = new Uint8Array([0x11, 0x90]);

async function selectBestVideoCodecConfig(width, height, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined') return null;

  // IMPORTANT: latencyMode: 'realtime' disables B-frame out-of-order PTS reordering
  // on Apple M1 VideoToolbox hardware encoders while maintaining full hardware acceleration!
  const candidates = [
    {
      muxerCodec: 'avc',
      label: 'H.264 (M1 硬體加速 Main/High)',
      config: {
        codec: width >= 1920 ? 'avc1.4d0028' : 'avc1.4d001f',
        width,
        height,
        bitrate,
        framerate: fps,
        latencyMode: 'realtime',
        hardwareAcceleration: 'prefer-hardware',
        avc: { format: 'avc' },
      },
    },
    {
      muxerCodec: 'avc',
      label: 'H.264 (High Profile)',
      config: {
        codec: width >= 1920 ? 'avc1.640028' : 'avc1.64001f',
        width,
        height,
        bitrate,
        framerate: fps,
        latencyMode: 'realtime',
        hardwareAcceleration: 'prefer-hardware',
        avc: { format: 'avc' },
      },
    },
    {
      muxerCodec: 'avc',
      label: 'H.264 (Baseline 相容模式)',
      config: {
        codec: width >= 1920 ? 'avc1.420028' : 'avc1.42001f',
        width,
        height,
        bitrate,
        framerate: fps,
        latencyMode: 'realtime',
        avc: { format: 'avc' },
      },
    },
    {
      muxerCodec: 'avc',
      label: 'H.264 (標準相容)',
      config: {
        codec: 'avc1.42001f',
        width,
        height,
        bitrate,
        framerate: fps,
        avc: { format: 'avc' },
      },
    },
    {
      muxerCodec: 'vp9',
      label: 'VP9 (MP4 相容編碼)',
      config: {
        codec: 'vp09.00.10.08',
        width,
        height,
        bitrate,
        framerate: fps,
      },
    },
  ];

  for (const item of candidates) {
    try {
      const res = await VideoEncoder.isConfigSupported(item.config);
      if (res?.supported) {
        return { ...item, config: res.config || item.config };
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function selectBestAudioCodecConfig(sampleRate = 48000, bitrate = 192_000) {
  if (typeof AudioEncoder === 'undefined') return null;

  const candidates = [
    {
      muxerCodec: 'aac',
      label: 'AAC-LC 48kHz',
      config: {
        codec: 'mp4a.40.2',
        sampleRate,
        numberOfChannels: 2,
        bitrate,
      },
    },
    {
      muxerCodec: 'opus',
      label: 'Opus 48kHz',
      config: {
        codec: 'opus',
        sampleRate,
        numberOfChannels: 2,
        bitrate,
      },
    },
  ];

  for (const item of candidates) {
    try {
      const res = await AudioEncoder.isConfigSupported(item.config);
      if (res?.supported) {
        return { ...item, config: res.config || item.config };
      }
    } catch {
      // try next
    }
  }
  return null;
}

/**
 * Sanitizes WebCodecs VideoDecoderConfig metadata so Apple Display P3 ("smpte432")
 * or missing VP9 colorSpace never crashes mp4-muxer's colr / vpcC box builders!
 */
function sanitizeVideoChunkMeta(meta) {
  if (!meta || typeof meta !== 'object') return undefined;
  if (!meta.decoderConfig) return meta;
  return {
    ...meta,
    decoderConfig: {
      ...meta.decoderConfig,
      colorSpace: BT709_COLOR_SPACE,
    },
  };
}

/**
 * Sanitizes WebCodecs AudioDecoderConfig metadata so missing AAC esds description
 * on macOS Safari/CoreAudio never crashes mp4-muxer!
 */
function sanitizeAudioChunkMeta(meta, muxerCodec) {
  if (!meta || typeof meta !== 'object') return undefined;
  if (!meta.decoderConfig) return meta;
  const desc =
    muxerCodec === 'aac' && !meta.decoderConfig.description
      ? AAC_48K_STEREO_ASC
      : meta.decoderConfig.description;
  return {
    ...meta,
    decoderConfig: {
      ...meta.decoderConfig,
      ...(desc ? { description: desc } : {}),
    },
  };
}

async function waitForQueueDrain(encoder, maxQueue = 4) {
  let guard = 0;
  while (encoder.state === 'configured' && encoder.encodeQueueSize > maxQueue && guard < 250) {
    guard += 1;
    await new Promise((resolve) => {
      let resolved = false;
      const done = () => {
        if (resolved) return;
        resolved = true;
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(done, 12);
      if ('ondequeue' in encoder) {
        encoder.addEventListener('dequeue', done, { once: true });
      }
    });
  }
}

function timelineHasAudibleClips(timeline) {
  const soloAudioTracks = timeline.tracks.filter((t) => t.type === 'audio' && t.solo);
  const activeTrackIds = new Set(
    timeline.tracks
      .filter((t) => {
        if (t.type !== 'audio' || t.muted) return false;
        if (soloAudioTracks.length > 0) return Boolean(t.solo);
        return true;
      })
      .map((t) => t.id)
  );
  return timeline.clips.some(
    (c) =>
      c.type === 'audio' &&
      activeTrackIds.has(c.trackId) &&
      !c.muted &&
      (c.volume ?? 1) > 0.001 &&
      c.duration > 0.02
  );
}

/**
 * Bulletproof Hardware-Accelerated YouTube MP4 Exporter.
 * - Uses addVideoChunkRaw / addAudioChunkRaw with guaranteed finite durations and monotonic timestamps.
 * - Isolates & frees temporary export decoders in finally {} so the page NEVER freezes or locks up.
 * - Automatically falls back to MediaRecorder if WebCodecs or AudioEncoder is unavailable or errors.
 */
export async function exportTimelineForYouTube({
  timeline,
  mediaPool,
  compositor,
  audioEngine,
  presetId = '1080p',
  onProgress = () => {},
  signal = null,
}) {
  const preset = YOUTUBE_PRESETS[presetId] || YOUTUBE_PRESETS['1080p'];
  const totalDuration = getProjectDuration(timeline.clips);
  if (totalDuration <= 0.05) {
    throw new Error('時間軸目前沒有任何片段，請先加入影片、圖片或字幕再輸出。');
  }

  const checkAborted = () => {
    if (signal?.aborted) {
      throw new DOMException('已取消輸出任務', 'AbortError');
    }
  };

  compositor.pauseAll();
  audioEngine.pauseAll();

  const hasAudioClips = timelineHasAudibleClips(timeline);
  const videoChoice = await selectBestVideoCodecConfig(
    preset.width,
    preset.height,
    preset.fps,
    preset.videoBitrate
  );
  const audioChoice = hasAudioClips
    ? await selectBestAudioCodecConfig(48000, preset.audioBitrate)
    : null;

  // If WebCodecs video is unavailable OR timeline has audio but browser lacks WebCodecs AudioEncoder (e.g. older Safari),
  // use native MediaRecorder fallback so audio + video are both preserved!
  if (!videoChoice || (hasAudioClips && !audioChoice)) {
    try {
      return await exportViaMediaRecorderFallback({
        timeline,
        mediaPool,
        compositor,
        audioEngine,
        preset,
        totalDuration,
        onProgress,
        signal,
      });
    } finally {
      compositor.disposeExportDecoders?.();
    }
  }

  let videoEncoder = null;
  let audioEncoder = null;

  try {
    onProgress({
      phase: 'audio',
      percent: 3,
      detail: '正在以 48kHz 混音合成所有音訊軌道...',
    });

    const sampleRate = 48000;
    const masterAudioBuffer =
      hasAudioClips && audioChoice
        ? await audioEngine.renderOfflineMasterMix(timeline, mediaPool, totalDuration, sampleRate)
        : null;

    checkAborted();

    const includeAudioTrack = Boolean(audioChoice && masterAudioBuffer);
    const frameDurationUs = Math.round(1_000_000 / preset.fps);
    const defaultAudioChunkDurUs = Math.round((1024 / sampleRate) * 1_000_000);

    const target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target,
      firstTimestampBehavior: 'offset',
      video: {
        codec: videoChoice.muxerCodec,
        width: preset.width,
        height: preset.height,
        frameRate: preset.fps,
      },
      ...(includeAudioTrack
        ? {
            audio: {
              codec: audioChoice.muxerCodec,
              numberOfChannels: 2,
              sampleRate,
            },
          }
        : {}),
      fastStart: 'in-memory',
    });

    let encoderError = null;
    let videoBaseTsUs = null;
    let lastVideoTsUs = -1;

    videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);

          const rawTs = Number.isFinite(chunk.timestamp) ? chunk.timestamp : 0;
          if (videoBaseTsUs === null) videoBaseTsUs = rawTs;
          let normTs = Math.max(0, Math.round(rawTs - videoBaseTsUs));
          if (lastVideoTsUs >= 0 && normTs <= lastVideoTsUs) {
            normTs = lastVideoTsUs + Math.max(1, Math.round(frameDurationUs * 0.5));
          }
          lastVideoTsUs = normTs;

          const safeDur =
            Number.isFinite(chunk.duration) && chunk.duration > 0
              ? Math.round(chunk.duration)
              : frameDurationUs;

          muxer.addVideoChunkRaw(
            data,
            chunk.type === 'key' ? 'key' : 'delta',
            normTs,
            safeDur,
            sanitizeVideoChunkMeta(meta)
          );
        } catch (err) {
          encoderError = err;
        }
      },
      error: (err) => {
        encoderError = err;
      },
    });
    videoEncoder.configure(videoChoice.config);

    if (includeAudioTrack) {
      let audioBaseTsUs = null;
      let lastAudioTsUs = -1;

      audioEncoder = new AudioEncoder({
        output: (chunk, meta) => {
          try {
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);

            const rawTs = Number.isFinite(chunk.timestamp) ? chunk.timestamp : 0;
            if (audioBaseTsUs === null) audioBaseTsUs = rawTs;
            let normTs = Math.max(0, Math.round(rawTs - audioBaseTsUs));
            if (lastAudioTsUs >= 0 && normTs < lastAudioTsUs) {
              normTs = lastAudioTsUs + 1;
            }
            lastAudioTsUs = normTs;

            const safeDur =
              Number.isFinite(chunk.duration) && chunk.duration > 0
                ? Math.round(chunk.duration)
                : defaultAudioChunkDurUs;

            muxer.addAudioChunkRaw(
              data,
              chunk.type === 'delta' ? 'delta' : 'key',
              normTs,
              safeDur,
              sanitizeAudioChunkMeta(meta, audioChoice.muxerCodec)
            );
          } catch (err) {
            encoderError = err;
          }
        },
        error: (err) => {
          encoderError = err;
        },
      });
      audioEncoder.configure(audioChoice.config);
    }

    // 1. Encode 48kHz multi-track master audio mix
    if (includeAudioTrack && audioEncoder && masterAudioBuffer) {
      onProgress({
        phase: 'audio-encode',
        percent: 9,
        detail: `正在編碼多軌混音音訊 (${audioChoice.label})...`,
      });

      const ch0 = masterAudioBuffer.getChannelData(0);
      const ch1 =
        masterAudioBuffer.numberOfChannels > 1 ? masterAudioBuffer.getChannelData(1) : ch0;
      const totalSamples = masterAudioBuffer.length;
      const chunkFrames = 1024;

      for (let offset = 0; offset < totalSamples; offset += chunkFrames) {
        checkAborted();
        if (encoderError) throw encoderError;

        const framesInChunk = Math.min(chunkFrames, totalSamples - offset);
        const planar = new Float32Array(framesInChunk * 2);
        planar.set(ch0.subarray(offset, offset + framesInChunk), 0);
        planar.set(ch1.subarray(offset, offset + framesInChunk), framesInChunk);

        const timestampUs = Math.round((offset / sampleRate) * 1_000_000);
        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate,
          numberOfFrames: framesInChunk,
          numberOfChannels: 2,
          timestamp: timestampUs,
          data: planar,
        });

        try {
          audioEncoder.encode(audioData);
        } finally {
          audioData.close();
        }

        if (audioEncoder.encodeQueueSize > 16) {
          await waitForQueueDrain(audioEncoder, 8);
        }
        if (offset % (chunkFrames * 64) === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      await audioEncoder.flush();
      audioEncoder.close();
      if (encoderError) throw encoderError;
    }

    // 2. Render & hardware-encode video frames sequentially
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = preset.width;
    exportCanvas.height = preset.height;

    const totalFrames = Math.max(1, Math.ceil(totalDuration * preset.fps));
    const keyframeInterval = preset.fps * 2;

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      checkAborted();
      if (encoderError) throw encoderError;

      const timeSec = frameIdx / preset.fps;
      await compositor.renderExportFrameAtTime(exportCanvas, timeline, mediaPool, timeSec);

      const timestampUs = Math.round((frameIdx * 1_000_000) / preset.fps);
      const frame = new VideoFrame(exportCanvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });

      try {
        videoEncoder.encode(frame, { keyFrame: frameIdx % keyframeInterval === 0 });
      } finally {
        frame.close();
      }

      if (videoEncoder.encodeQueueSize > 4) {
        await waitForQueueDrain(videoEncoder, 2);
      }

      const pct = Math.min(98, Math.round(12 + ((frameIdx + 1) / totalFrames) * 85));
      if (frameIdx % 2 === 0 || frameIdx === totalFrames - 1) {
        onProgress({
          phase: 'video-encode',
          percent: pct,
          currentFrame: frameIdx + 1,
          totalFrames,
          detail: `正在輸出畫面影格 ${frameIdx + 1} / ${totalFrames} (${videoChoice.label})`,
        });
      }
      // Yield every frame so macOS browser UI never freezes or marks page unresponsive!
      await new Promise((r) => setTimeout(r, 0));
    }

    onProgress({
      phase: 'finalize',
      percent: 99,
      detail: '正在寫入 YouTube FastStart MP4 索引標頭...',
    });

    await videoEncoder.flush();
    videoEncoder.close();
    if (encoderError) throw encoderError;

    muxer.finalize();
    const byteLen = target.buffer?.byteLength || 0;
    if (byteLen < 64) {
      throw new Error('封裝輸出緩衝區為空，切換至瀏覽器相容封裝模式重試');
    }

    const blob = new Blob([target.buffer], { type: 'video/mp4' });

    onProgress({
      phase: 'done',
      percent: 100,
      detail: `輸出完成！(${videoChoice.label}${includeAudioTrack ? ' + ' + audioChoice.label : ''})`,
    });

    return {
      blob,
      extension: 'mp4',
      codecSummary: `${videoChoice.label} / ${includeAudioTrack ? audioChoice.label : '無音訊'}`,
      width: preset.width,
      height: preset.height,
      duration: totalDuration,
    };
  } catch (err) {
    try {
      if (videoEncoder && videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {}
    try {
      if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {}

    if (err?.name === 'AbortError' || signal?.aborted) {
      throw err;
    }

    // Automatic resilient fallback to native MediaRecorder if hardware WebCodecs hit any platform quirk!
    onProgress({
      phase: 'fallback-retry',
      percent: 5,
      detail: '正在自動切換至 macOS 原生相容封裝引擎完成輸出...',
    });
    return await exportViaMediaRecorderFallback({
      timeline,
      mediaPool,
      compositor,
      audioEngine,
      preset,
      totalDuration,
      onProgress,
      signal,
    });
  } finally {
    compositor.disposeExportDecoders?.();
  }
}

async function exportViaMediaRecorderFallback({
  timeline,
  mediaPool,
  compositor,
  audioEngine,
  preset,
  totalDuration,
  onProgress,
  signal,
}) {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('您的瀏覽器版本過舊，建議使用 macOS Safari 16.4+ 或 Google Chrome 開啟此連結。');
  }

  const mimeCandidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm',
  ];
  const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';

  const canvas = document.createElement('canvas');
  canvas.width = preset.width;
  canvas.height = preset.height;

  const hasAudio = timelineHasAudibleClips(timeline);
  const masterBuf = hasAudio
    ? await audioEngine.renderOfflineMasterMix(timeline, mediaPool, totalDuration, 48000)
    : null;
  const liveMix = masterBuf ? audioEngine.createLiveMixStreamForFallback(masterBuf) : null;

  const canvasStream = canvas.captureStream(preset.fps);
  if (liveMix?.stream) {
    for (const track of liveMix.stream.getAudioTracks()) {
      canvasStream.addTrack(track);
    }
  }

  const chunks = [];
  const recorder = new MediaRecorder(canvasStream, {
    ...(chosenMime ? { mimeType: chosenMime } : {}),
    videoBitsPerSecond: preset.videoBitrate,
    audioBitsPerSecond: preset.audioBitrate,
  });

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stopped = new Promise((resolve, reject) => {
    recorder.onstop = resolve;
    recorder.onerror = (e) => reject(e.error || new Error('錄製封裝失敗'));
  });

  // Pre-render frame 0 before starting recorder so frame 0 is never blank
  await compositor.renderExportFrameAtTime(canvas, timeline, mediaPool, 0);

  recorder.start(250);
  if (liveMix) liveMix.start();

  const startWall = performance.now();
  while (true) {
    if (signal?.aborted) {
      if (liveMix) liveMix.stop();
      if (recorder.state !== 'inactive') recorder.stop();
      throw new DOMException('已取消輸出任務', 'AbortError');
    }
    const elapsed = (performance.now() - startWall) / 1000;
    if (elapsed >= totalDuration) break;

    compositor.renderPreviewFrame(canvas, timeline, mediaPool, elapsed, true, null);
    const pct = Math.min(98, Math.round((elapsed / totalDuration) * 98));
    onProgress({
      phase: 'fallback-record',
      percent: pct,
      detail: `原生相容模式輸出中 (${Math.round(elapsed)}s / ${Math.round(totalDuration)}s)...`,
    });
    await new Promise((r) => setTimeout(r, 1000 / preset.fps));
  }

  if (liveMix) liveMix.stop();
  compositor.pauseAll();
  if (recorder.state !== 'inactive') recorder.stop();
  await stopped;

  const finalMime = recorder.mimeType || chosenMime || 'video/mp4';
  const isMp4 = finalMime.includes('mp4');
  return {
    blob: new Blob(chunks, { type: finalMime }),
    extension: isMp4 ? 'mp4' : 'webm',
    codecSummary: `瀏覽器原生封裝 (${finalMime})`,
    width: preset.width,
    height: preset.height,
    duration: totalDuration,
  };
}
