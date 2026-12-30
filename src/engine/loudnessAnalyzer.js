/**
 * Audio Clip Loudness & Recommended Volume Analyzer (dBFS / YouTube Mixing Guidelines).
 *
 * Industry & YouTube Video Editing Reference Standards:
 * - 主講人聲 / 影片對白原音 (Dialogue / Main Voice): -12 dB ~ -6 dB (黃金目標均值 -9 dB，峰值 <= -1.5 dB 防爆音)
 * - 音效 / 無人聲純音樂主奏 (SFX / Solo Music): -18 dB ~ -12 dB (目標均值 -14 dB)
 * - 有人聲墊底背景音樂 (Background Music under Speech): -28 dB ~ -20 dB (目標均值 -23 dB，避免搶過人聲)
 */

export const MIXING_DB_PROFILES = {
  dialogue: {
    id: 'dialogue',
    label: '人聲對白 / 影片主音',
    rangeText: '-12 dB ~ -6 dB',
    targetRmsDb: -9.0,
    maxPeakDb: -1.5,
  },
  sfx: {
    id: 'sfx',
    label: '音效 / 純音樂主奏',
    rangeText: '-18 dB ~ -12 dB',
    targetRmsDb: -14.0,
    maxPeakDb: -2.0,
  },
  bgm: {
    id: 'bgm',
    label: '墊底背景音樂 (BGM)',
    rangeText: '-28 dB ~ -20 dB',
    targetRmsDb: -23.0,
    maxPeakDb: -10.0,
  },
};

// Lightweight downsampled envelope cache (100 buckets per second -> ~400 floats/sec!)
const mediaEnvelopeCache = new Map(); // mediaId -> Promise<{ bucketsPerSec, rmsBuckets, peakBuckets } | null>

export function linearToDb(linear) {
  if (!Number.isFinite(linear) || linear <= 0.00001) return -90;
  return Number((20 * Math.log10(linear)).toFixed(1));
}

export function detectRecommendedProfileId(clip, trackName = '') {
  const combined = `${clip?.name || ''} ${trackName}`.toLowerCase();
  if (
    combined.includes('背景') ||
    combined.includes('配樂') ||
    combined.includes('bgm') ||
    combined.includes('music') ||
    combined.startsWith('a2')
  ) {
    // Note: if it's a separated video audio clip ("[音訊]"), prioritize dialogue even if dragged to A2 unless named bgm
    if ((clip?.name || '').includes('[音訊]')) {
      return 'dialogue';
    }
    return 'bgm';
  }
  if (combined.includes('音效') || combined.includes('sfx')) {
    return 'sfx';
  }
  return 'dialogue';
}

export function computeRecommendedVolumeFromDb(rawRmsDb, rawPeakDb, profileId = 'dialogue') {
  const profile = MIXING_DB_PROFILES[profileId] || MIXING_DB_PROFILES.dialogue;
  if (!Number.isFinite(rawRmsDb) || rawRmsDb <= -75) {
    // Silent or near-silent clip
    return {
      recommendedVolume: 1.0,
      recommendedPercent: 100,
      projectedRmsDb: rawRmsDb,
      profile,
      isSilent: true,
    };
  }

  const desiredGainDb = profile.targetRmsDb - rawRmsDb;
  const maxAllowedGainDb = profile.maxPeakDb - rawPeakDb;
  const safeGainDb = Math.min(desiredGainDb, maxAllowedGainDb);

  let linearGain = Math.pow(10, safeGainDb / 20);
  linearGain = Math.max(0.05, Math.min(2.0, linearGain));

  // Snap to clean 1% increments
  const percent = Math.max(5, Math.min(200, Math.round(linearGain * 100)));
  const finalGain = Number((percent / 100).toFixed(2));
  const projectedRmsDb = Number((rawRmsDb + 20 * Math.log10(finalGain)).toFixed(1));

  return {
    recommendedVolume: finalGain,
    recommendedPercent: percent,
    projectedRmsDb,
    profile,
    isSilent: false,
  };
}

async function decodeMediaEnvelope(media) {
  if (!media?.file || typeof window === 'undefined') return null;
  // Cap automatic full-file decode at 90 MB to protect 8GB MacBook Pro memory
  if (media.file.size > 90 * 1024 * 1024) {
    return {
      bucketsPerSec: 1,
      rmsBuckets: new Float32Array([0.16]), // ~ -15.9 dBFS typical camera audio fallback
      peakBuckets: new Float32Array([0.55]),
      estimated: true,
    };
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;

  let ctx = null;
  try {
    const buf = await media.file.arrayBuffer();
    // Decode at low 16kHz mono-equivalent overhead where supported
    ctx = new AudioCtx({ sampleRate: 16000 });
    const audioBuf = await ctx.decodeAudioData(buf);
    const ch0 = audioBuf.getChannelData(0);
    const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : null;
    const sr = audioBuf.sampleRate;

    const bucketsPerSec = 20; // 50ms window resolution (ITU-style loudness gating buckets)
    const samplesPerBucket = Math.max(1, Math.floor(sr / bucketsPerSec));
    const totalBuckets = Math.max(1, Math.ceil(ch0.length / samplesPerBucket));

    const rmsBuckets = new Float32Array(totalBuckets);
    const peakBuckets = new Float32Array(totalBuckets);

    for (let b = 0; b < totalBuckets; b++) {
      const start = b * samplesPerBucket;
      const end = Math.min(ch0.length, start + samplesPerBucket);
      let sumSq = 0;
      let peak = 0;
      let count = 0;
      for (let i = start; i < end; i += 2) {
        const s = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
        const abs = Math.abs(s);
        if (abs > peak) peak = abs;
        sumSq += s * s;
        count += 1;
      }
      rmsBuckets[b] = count > 0 ? Math.sqrt(sumSq / count) : 0;
      peakBuckets[b] = peak;
    }

    return { bucketsPerSec, rmsBuckets, peakBuckets, estimated: false };
  } catch {
    return null;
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

/**
 * Analyzes the trimmed segment [clip.sourceOffset, clip.sourceOffset + clip.duration] of an audio clip
 * using gated RMS (ignoring dead silence gaps < -55 dB so speech pauses don't artificially over-boost dialogue!).
 */
export async function analyzeClipLoudness(media, clip, trackName = '') {
  if (!media) return null;
  if (!mediaEnvelopeCache.has(media.id)) {
    mediaEnvelopeCache.set(media.id, decodeMediaEnvelope(media));
  }
  const env = await mediaEnvelopeCache.get(media.id);
  if (!env) return null;

  const startSec = Math.max(0, clip.sourceOffset || 0);
  const endSec = startSec + Math.max(0.1, clip.duration || 1);
  const iStart = Math.max(0, Math.min(env.rmsBuckets.length - 1, Math.floor(startSec * env.bucketsPerSec)));
  const iEnd = Math.max(iStart + 1, Math.min(env.rmsBuckets.length, Math.ceil(endSec * env.bucketsPerSec)));

  let peak = 0;
  let gatedSumSq = 0;
  let gatedCount = 0;
  let allSumSq = 0;
  let allCount = 0;
  const gateThreshold = 0.002; // ~ -54 dBFS silence gate

  for (let i = iStart; i < iEnd; i++) {
    const r = env.rmsBuckets[i];
    const p = env.peakBuckets[i];
    if (p > peak) peak = p;
    allSumSq += r * r;
    allCount += 1;
    if (r >= gateThreshold) {
      gatedSumSq += r * r;
      gatedCount += 1;
    }
  }

  const effectiveRms =
    gatedCount > 0
      ? Math.sqrt(gatedSumSq / gatedCount)
      : allCount > 0
        ? Math.sqrt(allSumSq / allCount)
        : 0;

  const rawRmsDb = linearToDb(effectiveRms);
  const rawPeakDb = linearToDb(peak);
  const primaryProfileId = detectRecommendedProfileId(clip, trackName);

  const primary = computeRecommendedVolumeFromDb(rawRmsDb, rawPeakDb, primaryProfileId);
  const allRecommendations = {
    dialogue: computeRecommendedVolumeFromDb(rawRmsDb, rawPeakDb, 'dialogue'),
    bgm: computeRecommendedVolumeFromDb(rawRmsDb, rawPeakDb, 'bgm'),
    sfx: computeRecommendedVolumeFromDb(rawRmsDb, rawPeakDb, 'sfx'),
  };

  return {
    rawRmsDb,
    rawPeakDb,
    estimated: Boolean(env.estimated),
    primaryProfileId,
    primary,
    allRecommendations,
  };
}
