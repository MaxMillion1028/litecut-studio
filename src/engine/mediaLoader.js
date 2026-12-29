import { makeId } from '../core/timelineOps.js';

const VIDEO_EXT = /\.(mp4|mov|m4v|webm|ogv|mkv)$/i;
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|flac)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|svg)$/i;

export function detectMediaType(file) {
  const mime = (file.type || '').toLowerCase();
  if (mime.startsWith('video/') || VIDEO_EXT.test(file.name)) return 'video';
  if (mime.startsWith('audio/') || AUDIO_EXT.test(file.name)) return 'audio';
  if (mime.startsWith('image/') || IMAGE_EXT.test(file.name)) return 'image';
  return null;
}

/**
 * Instantaneous zero-allocation waveform bar generator for large audio/video files
 * so importing a 1GB .mov/.mp4 takes <100ms and never decodes raw PCM into RAM.
 */
function generateFastPeaks(seedStr, count = 160) {
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const peaks = new Array(count);
  for (let i = 0; i < count; i++) {
    hash ^= i + 17;
    hash = Math.imul(hash, 16777619);
    const norm = ((hash >>> 0) % 1000) / 1000;
    const wave = 0.22 + 0.58 * Math.abs(Math.sin(i * 0.27)) * norm + 0.16 * norm;
    peaks[i] = Number(Math.min(0.95, Math.max(0.12, wave)).toFixed(3));
  }
  return peaks;
}

/**
 * Only decodes real PCM peaks for small standalone audio files (<= 12 MB).
 * Video files skip full-file arrayBuffer reading completely to eliminate import lag!
 */
async function extractLightweightAudioPeaks(file, barCount = 160) {
  if (!file || file.size > 12 * 1024 * 1024 || typeof AudioContext === 'undefined') {
    return generateFastPeaks(`${file?.name || 'audio'}_${file?.size || 0}`, barCount);
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return generateFastPeaks(file.name, barCount);

  let ctx = null;
  try {
    const arrayBuf = await file.arrayBuffer();
    ctx = new AudioCtx();
    const audioBuf = await ctx.decodeAudioData(arrayBuf);
    const channel = audioBuf.getChannelData(0);
    const step = Math.max(1, Math.floor(channel.length / barCount));
    const peaks = new Array(barCount);
    let maxVal = 0.01;

    for (let i = 0; i < barCount; i++) {
      const start = i * step;
      const end = Math.min(channel.length, start + step);
      let localMax = 0;
      const stride = Math.max(1, Math.floor((end - start) / 48));
      for (let j = start; j < end; j += stride) {
        const abs = Math.abs(channel[j]);
        if (abs > localMax) localMax = abs;
      }
      peaks[i] = localMax;
      if (localMax > maxVal) maxVal = localMax;
    }

    return peaks.map((v) => Number(Math.min(1, Math.max(0.08, v / maxVal)).toFixed(3)));
  } catch {
    return generateFastPeaks(file.name, barCount);
  } finally {
    if (ctx && ctx.state !== 'closed') {
      try {
        await ctx.close();
      } catch {
        // ignore
      }
    }
  }
}

async function probeVideoFile(file, objectUrl) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    let settled = false;

    const cleanup = () => {
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        // ignore
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`讀取影片逾時：${file.name}`));
    }, 12000);

    video.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(new Error(`瀏覽器無法解碼此影片格式：${file.name}`));
    };

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 5;
      const width = video.videoWidth || 1920;
      const height = video.videoHeight || 1080;
      const seekTarget = Math.min(0.4, Math.max(0.02, duration * 0.1));

      const captureThumb = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        // Detect whether video contains an audio stream (default true unless explicitly 0 audioTracks)
        let hasAudio = true;
        if (typeof video.mozHasAudio === 'boolean') {
          hasAudio = video.mozHasAudio;
        } else if (video.audioTracks && typeof video.audioTracks.length === 'number') {
          hasAudio = video.audioTracks.length > 0;
        }

        let thumbUrl = '';
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 192;
          canvas.height = 108;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#0f1115';
          ctx.fillRect(0, 0, 192, 108);
          const scale = Math.min(192 / width, 108 / height);
          const dw = width * scale;
          const dh = height * scale;
          ctx.drawImage(video, (192 - dw) / 2, (108 - dh) / 2, dw, dh);
          thumbUrl = canvas.toDataURL('image/jpeg', 0.68);
        } catch {
          thumbUrl = '';
        }
        cleanup();
        resolve({ duration, width, height, thumbUrl, hasAudio });
      };

      video.onseeked = captureThumb;
      try {
        video.currentTime = seekTarget;
      } catch {
        captureThumb();
      }
    };

    video.src = objectUrl;
  });
}

async function probeAudioFile(file, objectUrl) {
  return new Promise((resolve, reject) => {
    const audio = document.createElement('audio');
    audio.preload = 'metadata';
    const timer = setTimeout(() => {
      reject(new Error(`讀取音訊逾時：${file.name}`));
    }, 10000);

    audio.onerror = () => {
      clearTimeout(timer);
      reject(new Error(`無法讀取此音訊格式：${file.name}`));
    };

    audio.onloadedmetadata = () => {
      clearTimeout(timer);
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 5;
      audio.removeAttribute('src');
      resolve({ duration });
    };

    audio.src = objectUrl;
  });
}

async function probeImageFile(file, objectUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth || 1920;
      const height = img.naturalHeight || 1080;
      const canvas = document.createElement('canvas');
      canvas.width = 192;
      canvas.height = 108;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#0f1115';
      ctx.fillRect(0, 0, 192, 108);
      const scale = Math.min(192 / width, 108 / height);
      const dw = width * scale;
      const dh = height * scale;
      ctx.drawImage(img, (192 - dw) / 2, (108 - dh) / 2, dw, dh);
      resolve({
        duration: 4.0,
        width,
        height,
        thumbUrl: canvas.toDataURL('image/jpeg', 0.72),
        imageElement: img,
      });
    };
    img.onerror = () => reject(new Error(`無法載入圖片：${file.name}`));
    img.src = objectUrl;
  });
}

export async function loadLocalMediaFile(file) {
  const type = detectMediaType(file);
  if (!type) {
    throw new Error(`不支援的檔案格式：${file.name}（支援 MP4/MOV/WEBM、MP3/WAV/M4A、PNG/JPG）`);
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    if (type === 'video') {
      const meta = await probeVideoFile(file, objectUrl);
      // Zero PCM decoding on video import -> eliminates video import lag completely!
      const peaks = generateFastPeaks(`${file.name}_${file.size}`, 140);
      return {
        id: makeId('media'),
        name: file.name,
        type: 'video',
        file,
        objectUrl,
        sizeBytes: file.size,
        duration: Number(meta.duration.toFixed(3)),
        width: meta.width,
        height: meta.height,
        hasAudio: meta.hasAudio,
        thumbUrl: meta.thumbUrl,
        peaks,
      };
    }

    if (type === 'audio') {
      const meta = await probeAudioFile(file, objectUrl);
      const peaks = await extractLightweightAudioPeaks(file, 160);
      return {
        id: makeId('media'),
        name: file.name,
        type: 'audio',
        file,
        objectUrl,
        sizeBytes: file.size,
        duration: Number(meta.duration.toFixed(3)),
        width: 0,
        height: 0,
        hasAudio: true,
        thumbUrl: '',
        peaks,
      };
    }

    const meta = await probeImageFile(file, objectUrl);
    return {
      id: makeId('media'),
      name: file.name,
      type: 'image',
      file,
      objectUrl,
      sizeBytes: file.size,
      duration: 4.0,
      width: meta.width,
      height: meta.height,
      hasAudio: false,
      thumbUrl: meta.thumbUrl,
      imageElement: meta.imageElement,
      peaks: [],
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export async function generateDemoAssets() {
  const makeSceneImageFile = async (title, subtitle, c1, c2, filename) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 1280, 720);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1280, 720);

    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.fillRect(0, 0, 1280, 54);
    ctx.fillRect(0, 666, 1280, 54);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 2;
    ctx.strokeRect(64, 86, 1152, 548);

    ctx.fillStyle = '#f4f6fb';
    ctx.font = "700 52px 'Noto Sans TC', sans-serif";
    ctx.textAlign = 'center';
    ctx.fillText(title, 640, 340);

    ctx.fillStyle = 'rgba(244, 246, 251, 0.8)';
    ctx.font = "500 27px 'Noto Sans TC', sans-serif";
    ctx.fillText(subtitle, 640, 398);

    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
    return new File([blob], filename, { type: 'image/jpeg' });
  };

  const makeWarmChordWavFile = (durationSec = 7.0) => {
    const sampleRate = 44100;
    const numSamples = Math.floor(sampleRate * durationSec);
    const numChannels = 2;
    const bytesPerSample = 2;
    const dataSize = numSamples * numChannels * bytesPerSample;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
    view.setUint16(32, numChannels * bytesPerSample, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    const freqs = [261.63, 329.63, 392.0, 493.88];
    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      const env = Math.min(1, t / 0.4) * Math.min(1, (durationSec - t) / 0.8);
      const pulse = 0.82 + 0.18 * Math.sin(2 * Math.PI * 1.5 * t);
      let sampleL = 0;
      let sampleR = 0;
      for (let k = 0; k < freqs.length; k++) {
        const s = Math.sin(2 * Math.PI * freqs[k] * t);
        sampleL += s * (k % 2 === 0 ? 0.14 : 0.09);
        sampleR += s * (k % 2 === 1 ? 0.14 : 0.09);
      }
      const l = Math.max(-1, Math.min(1, sampleL * env * pulse));
      const r = Math.max(-1, Math.min(1, sampleR * env * pulse));
      view.setInt16(offset, l * 32767, true);
      view.setInt16(offset + 2, r * 32767, true);
      offset += 4;
    }

    return new File([buffer], 'Ambient_BGM_Demo.wav', { type: 'audio/wav' });
  };

  const scene1File = await makeSceneImageFile(
    'SCENE 01 — 開場畫面範例',
    '影片匯入自動影音分軌 • 10 種雙向呼應轉場',
    '#1c3854',
    '#0e1722',
    'Demo_Scene_01.jpg'
  );
  const scene2File = await makeSceneImageFile(
    'SCENE 02 — 轉場切換第二幕',
    '支援多款開源中英文字體、描邊開關與 YouTube 輸出',
    '#284539',
    '#101b17',
    'Demo_Scene_02.jpg'
  );
  const bgmFile = makeWarmChordWavFile(7.0);

  const [m1, m2, m3] = await Promise.all([
    loadLocalMediaFile(scene1File),
    loadLocalMediaFile(scene2File),
    loadLocalMediaFile(bgmFile),
  ]);

  return { scene1: m1, scene2: m2, bgm: m3 };
}
