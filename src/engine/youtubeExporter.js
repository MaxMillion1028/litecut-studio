import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { getProjectDuration } from '../core/timelineOps.js';

export const YOUTUBE_PRESETS = {
  '1080p': {
    id: '1080p',
    label: 'YouTube 1080p Full HD (建議標準)',
    width: 1920,
    height: 1080,
    fps: 30,
    videoBitrate: 8_000_000, // 8 Mbps H.264 High Profile
    audioBitrate: 192_000, // 192 kbps Stereo 48kHz
  },
  '720p': {
    id: '720p',
    label: 'YouTube 720p HD (檔案較小・匯出最快)',
    width: 1280,
    height: 720,
    fps: 30,
    videoBitrate: 4_500_000, // 4.5 Mbps
    audioBitrate: 192_000,
  },
};

async function selectBestVideoCodecConfig(width, height, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined') return null;

  const candidates = [
    // 1. Apple M1 Hardware H.264 High Profile (Level 4.0 / 3.1)
    {
      muxerCodec: 'avc',
      label: 'H.264 (M1 硬體加速 High Profile)',
      config: {
        codec: width >= 1920 ? 'avc1.640028' : 'avc1.64001f',
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration: 'prefer-hardware',
        avc: { format: 'avc' },
      },
    },
    // 2. H.264 Main Profile (Hardware or Software)
    {
      muxerCodec: 'avc',
      label: 'H.264 (Main Profile)',
      config: {
        codec: width >= 1920 ? 'avc1.4d0028' : 'avc1.4d001f',
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration: 'no-preference',
        avc: { format: 'avc' },
      },
    },
    // 3. H.264 Baseline Profile
    {
      muxerCodec: 'avc',
      label: 'H.264 (Baseline)',
      config: {
        codec: 'avc1.42001f',
        width,
        height,
        bitrate,
        framerate: fps,
        avc: { format: 'avc' },
      },
    },
    // 4. Open-source Chromium fallback (VP9 inside MP4 — also natively accepted by YouTube)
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
    // 1. macOS M1 / Windows / Chrome native AAC-LC (YouTube primary recommendation)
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
    // 2. Fallback Opus in MP4 (supported on Linux Chromium & YouTube ingestion)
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

async function waitForQueueDrain(encoder, maxQueue = 6) {
  while (encoder.encodeQueueSize > maxQueue) {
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

/**
 * Primary Hardware-Accelerated WebCodecs MP4 Exporter.
 * Falls back automatically to MediaRecorder MP4 if WebCodecs is unavailable (e.g. older Safari).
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

  const videoChoice = await selectBestVideoCodecConfig(
    preset.width,
    preset.height,
    preset.fps,
    preset.videoBitrate
  );
  const audioChoice = await selectBestAudioCodecConfig(48000, preset.audioBitrate);

  if (!videoChoice) {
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
  }

  onProgress({
    phase: 'audio',
    percent: 3,
    detail: '正在以 48kHz 混音合成多軌音訊與淡入淡出...',
  });

  const sampleRate = 48000;
  const masterAudioBuffer = audioChoice
    ? await audioEngine.renderOfflineMasterMix(timeline, mediaPool, totalDuration, sampleRate)
    : null;

  checkAborted();

  const includeAudioTrack = Boolean(audioChoice && masterAudioBuffer);
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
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

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      encoderError = err;
    },
  });
  videoEncoder.configure(videoChoice.config);

  let audioEncoder = null;
  if (includeAudioTrack) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (err) => {
        encoderError = err;
      },
    });
    audioEncoder.configure(audioChoice.config);
  }

  // 1. Encode 48kHz stereo audio track first in lightweight 1024-sample planar chunks
  if (includeAudioTrack && audioEncoder && masterAudioBuffer) {
    onProgress({
      phase: 'audio-encode',
      percent: 10,
      detail: `正在編碼音訊軌 (${audioChoice.label})...`,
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

      if (audioEncoder.encodeQueueSize > 20) {
        await waitForQueueDrain(audioEncoder, 10);
      }
    }

    await audioEncoder.flush();
    audioEncoder.close();
  }

  // 2. Render & hardware-encode video frames sequentially with strict GPU frame release
  const exportCanvas = document.createElement('canvas');
  exportCanvas.width = preset.width;
  exportCanvas.height = preset.height;

  const totalFrames = Math.max(1, Math.ceil(totalDuration * preset.fps));
  const frameDurationUs = Math.round(1_000_000 / preset.fps);
  const keyframeInterval = preset.fps * 2; // YouTube recommended 2-second closed GOP

  try {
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

      // Prevent uncompressed VideoFrames from piling up in M1 unified memory
      if (videoEncoder.encodeQueueSize > 6) {
        await waitForQueueDrain(videoEncoder, 3);
      }

      if (frameIdx % 3 === 0 || frameIdx === totalFrames - 1) {
        const pct = Math.min(98, Math.round(12 + ((frameIdx + 1) / totalFrames) * 85));
        onProgress({
          phase: 'video-encode',
          percent: pct,
          currentFrame: frameIdx + 1,
          totalFrames,
          detail: `正在輸出畫面影格 ${frameIdx + 1} / ${totalFrames} (${videoChoice.label})`,
        });
        // Yield briefly so UI remains responsive
        await new Promise((r) => setTimeout(r, 0));
      }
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
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // ignore
    }
    try {
      if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Fallback exporter for older Safari builds where WebCodecs is unavailable.
 */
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
  const chosenMime =
    mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';

  const canvas = document.createElement('canvas');
  canvas.width = preset.width;
  canvas.height = preset.height;

  const masterBuf = await audioEngine.renderOfflineMasterMix(
    timeline,
    mediaPool,
    totalDuration,
    48000
  );
  const liveMix = audioEngine.createLiveMixStreamForFallback(masterBuf);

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

  recorder.start(250);
  if (liveMix) liveMix.start();

  const startWall = performance.now();
  while (true) {
    if (signal?.aborted) {
      if (liveMix) liveMix.stop();
      recorder.stop();
      throw new DOMException('已取消輸出任務', 'AbortError');
    }
    const elapsed = (performance.now() - startWall) / 1000;
    if (elapsed >= totalDuration) break;

    compositor.renderPreviewFrame(canvas, timeline, mediaPool, elapsed, true, null);
    const pct = Math.min(98, Math.round((elapsed / totalDuration) * 98));
    onProgress({
      phase: 'fallback-record',
      percent: pct,
      detail: `相容模式即時合成輸出中 (${Math.round(elapsed)}s / ${Math.round(totalDuration)}s)...`,
    });
    await new Promise((r) => setTimeout(r, 1000 / preset.fps));
  }

  if (liveMix) liveMix.stop();
  compositor.pauseAll();
  recorder.stop();
  await stopped;

  const isMp4 = (recorder.mimeType || chosenMime).includes('mp4');
  return {
    blob: new Blob(chunks, { type: recorder.mimeType || 'video/mp4' }),
    extension: isMp4 ? 'mp4' : 'webm',
    codecSummary: `瀏覽器原生封裝 (${recorder.mimeType || 'MP4'})`,
    width: preset.width,
    height: preset.height,
    duration: totalDuration,
  };
}
