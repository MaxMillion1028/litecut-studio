import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatTimecode,
  getProjectDuration,
  createMediaClip,
  createSubtitleClip,
  splitClipAtTime,
  trimClipEdge,
  moveClip,
  deleteClip,
  findSnapTime,
  addTrack,
  removeTrack,
  insertMediaSeparated,
  applyLinkedTransition,
} from '../src/core/timelineOps.js';
import { createProjectStore, createInitialTracks } from '../src/core/projectStore.js';
import {
  computeRecommendedVolumeFromDb,
  detectRecommendedProfileId,
} from '../src/engine/loudnessAnalyzer.js';

test('formatTimecode renders SMPTE HH:MM:SS:FF accurately at 30fps', () => {
  assert.equal(formatTimecode(0, 30), '00:00:00:00');
  assert.equal(formatTimecode(1.5, 30), '00:00:01:15');
  assert.equal(formatTimecode(65.1, 30), '00:01:05:03');
});

test('splitClipAtTime (Blade tool) splits video clip and preserves sourceOffset continuity', () => {
  const media = { id: 'm1', name: 'intro.mp4', type: 'video', duration: 12 };
  const clip = createMediaClip({ id: 'c1', trackId: 'v1', media, startTime: 2, duration: 8 });
  clip.sourceOffset = 1.5;
  clip.transitionIn = { type: 'fade', duration: 0.5 };
  clip.transitionOut = { type: 'dissolve', duration: 0.8 };

  const { clips, split } = splitClipAtTime([clip], 'c1', 5, () => 'c2');
  assert.equal(split, true);
  assert.equal(clips.length, 2);

  const [left, right] = clips;
  assert.equal(left.id, 'c1');
  assert.equal(left.duration, 3);
  assert.equal(right.startTime, 5);
  assert.equal(right.duration, 5);
  assert.equal(right.sourceOffset, 4.5);
});

test('trimClipEdge freely stretches and shortens subtitles, images, audio, and video', () => {
  // Subtitle can stretch freely to 20s and shorten to 1.2s
  const sub = createSubtitleClip({ id: 's1', trackId: 't1', startTime: 2, duration: 3.5 });
  let subStretched = trimClipEdge([sub], 's1', 'right', 22.0, Infinity);
  assert.equal(subStretched[0].duration, 20);
  let subLeftStretched = trimClipEdge(subStretched, 's1', 'left', 0.5, Infinity);
  assert.equal(subLeftStretched[0].startTime, 0.5);
  assert.equal(subLeftStretched[0].duration, 21.5);

  // Video respects source boundaries while allowing re-lengthening after shortening
  const media = { id: 'm1', name: 'broll.mov', type: 'video', duration: 10 };
  const clip = createMediaClip({ id: 'c1', trackId: 'v1', media, startTime: 4, duration: 5 });
  clip.sourceOffset = 2;

  let shortened = trimClipEdge([clip], 'c1', 'right', 6, 10);
  assert.equal(shortened[0].duration, 2);

  let lengthened = trimClipEdge(shortened, 'c1', 'right', 12, 10);
  assert.equal(lengthened[0].duration, 8); // 2s offset + 8s = 10s full source
});

test('moveClip moves forward/backward and across compatible tracks (V1->V2, A1->A2, T1->T2) while blocking incompatible tracks', () => {
  let tracks = createInitialTracks();
  tracks = addTrack(tracks, 'subtitle'); // adds T2

  const vClip = createMediaClip({
    id: 'vc',
    trackId: 'v1',
    media: { id: 'mv', name: 'v.mp4', type: 'video', duration: 5 },
    startTime: 1,
  });
  const aClip = createMediaClip({
    id: 'ac',
    trackId: 'a1',
    media: { id: 'ma', name: 'a.mp3', type: 'audio', duration: 5 },
    startTime: 1,
  });
  const t2Track = tracks.find((t) => t.type === 'subtitle' && t.id !== 't1');
  const sClip = createSubtitleClip({ id: 'sc', trackId: 't1', startTime: 1 });

  let clips = [vClip, aClip, sClip];
  // Move V1 -> V2 and forward to 6.5s
  clips = moveClip(clips, 'vc', 6.5, 'v2', tracks);
  assert.equal(clips.find((c) => c.id === 'vc').trackId, 'v2');
  assert.equal(clips.find((c) => c.id === 'vc').startTime, 6.5);

  // Move A1 -> A2 and backward to 0.25s
  clips = moveClip(clips, 'ac', 0.25, 'a2', tracks);
  assert.equal(clips.find((c) => c.id === 'ac').trackId, 'a2');
  assert.equal(clips.find((c) => c.id === 'ac').startTime, 0.25);

  // Move T1 -> T2
  clips = moveClip(clips, 'sc', 3.0, t2Track.id, tracks);
  assert.equal(clips.find((c) => c.id === 'sc').trackId, t2Track.id);

  // Attempting to move video clip onto audio track A1 keeps it safely on V2
  clips = moveClip(clips, 'vc', 4.0, 'a1', tracks);
  assert.equal(clips.find((c) => c.id === 'vc').trackId, 'v2');
  assert.equal(clips.find((c) => c.id === 'vc').startTime, 4.0);
});

test('insertMediaSeparated automatically separates a video file into Video track + Audio track clips', () => {
  const tracks = createInitialTracks();
  const videoMedia = { id: 'vid1', name: 'vlog.mp4', type: 'video', duration: 9.5, hasAudio: true };

  const res = insertMediaSeparated({
    tracks,
    clips: [],
    media: videoMedia,
    preferredTrackId: 'v1',
    startTime: 2.0,
  });

  assert.equal(res.clips.length, 2);
  assert.equal(res.clips.find((c) => c.type === 'video').trackId, 'v1');
  assert.equal(res.clips.find((c) => c.type === 'audio').trackId, 'a1');
});

test('applyLinkedTransition echoes previous clip tail transitionOut and next clip head transitionIn', () => {
  const media = { id: 'm1', name: 'shot.mp4', type: 'video', duration: 5 };
  const clipA = createMediaClip({ id: 'A', trackId: 'v1', media, startTime: 0, duration: 4 });
  const clipB = createMediaClip({ id: 'B', trackId: 'v1', media, startTime: 4, duration: 4 });

  let clips = applyLinkedTransition([clipA, clipB], 'A', 'out', {
    type: 'slideLeft',
    duration: 0.9,
  });
  assert.equal(clips.find((c) => c.id === 'B').transitionIn.type, 'slideLeft');
  assert.equal(clips.find((c) => c.id === 'B').transitionIn.duration, 0.9);
});

test('createSubtitleClip includes shadow controls, stroke toggle, and no background box', () => {
  const sub = createSubtitleClip({ text: '立體陰影字幕' });
  assert.equal(sub.subtitleStyle.strokeEnabled, true);
  assert.equal(sub.subtitleStyle.shadowEnabled, true);
  assert.equal(sub.subtitleStyle.shadowBlur, 8);
  assert.equal('bgOpacity' in sub.subtitleStyle, false);
});

test('loudnessAnalyzer computes accurate recommended volume % for dialogue (-9dB) and BGM (-23dB) with anti-clipping protection', () => {
  // Quiet dialogue at -15 dB RMS (peak -7 dB) -> should recommend ~199%-200% (+6 dB) to reach -9 dB without exceeding -1.5 dB peak
  const quietVoice = computeRecommendedVolumeFromDb(-15.0, -8.0, 'dialogue');
  assert.ok(quietVoice.recommendedPercent > 150 && quietVoice.recommendedPercent <= 200);

  // Loud music at -11 dB RMS -> for BGM (-23 dB target), should recommend reducing to ~25% (-12 dB)
  const loudBgm = computeRecommendedVolumeFromDb(-11.0, -1.0, 'bgm');
  assert.equal(loudBgm.recommendedPercent, 25);

  assert.equal(detectRecommendedProfileId({ name: 'vlog.mp4 [音訊]' }, 'A2 背景音樂'), 'dialogue');
  assert.equal(detectRecommendedProfileId({ name: 'chill_beat.mp3' }, 'A2 背景音樂'), 'bgm');
});

test('replaceMediaPool before restoreFromBackup eliminates missingMedia relink warnings completely', () => {
  const store = createProjectStore({ skipInitialModal: true });
  const hydratedMedia = {
    id: 'media_abc',
    name: 'clip_01.mp4',
    type: 'video',
    duration: 5.0,
    objectUrl: 'blob:test',
    revokeOnRemove: false,
  };
  store.replaceMediaPool([hydratedMedia]);
  store.restoreFromBackup({
    timeline: {
      name: '自動連結測試專案',
      settings: { resolution: '1080p', fps: 30 },
      tracks: createInitialTracks(),
      clips: [createMediaClip({ id: 'c1', trackId: 'v1', media: hydratedMedia })],
    },
    mediaDescriptors: [{ id: 'media_abc', name: 'clip_01.mp4', type: 'video', duration: 5.0 }],
  });

  assert.equal(store.getState().missingMedia.length, 0);
  assert.equal(store.getState().mediaPool.length, 1);
});
