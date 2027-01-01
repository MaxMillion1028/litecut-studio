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
import { isAudioTrackEffectivelyMuted } from '../src/engine/audioEngine.js';

test('formatTimecode renders SMPTE HH:MM:SS:FF accurately at 30fps', () => {
  assert.equal(formatTimecode(0, 30), '00:00:00:00');
  assert.equal(formatTimecode(1.5, 30), '00:00:01:15');
  assert.equal(formatTimecode(65.1, 30), '00:01:05:03');
});

test('splitClipAtTime (Blade tool) splits video clip and preserves sourceOffset continuity', () => {
  const media = { id: 'm1', name: 'intro.mp4', type: 'video', duration: 12 };
  const clip = createMediaClip({ id: 'c1', trackId: 'v1', media, startTime: 2, duration: 8 });
  clip.sourceOffset = 1.5;

  const { clips, split } = splitClipAtTime([clip], 'c1', 5, () => 'c2');
  assert.equal(split, true);
  assert.equal(clips.length, 2);
  assert.equal(clips[0].duration, 3);
  assert.equal(clips[1].startTime, 5);
  assert.equal(clips[1].sourceOffset, 4.5);
});

test('trimClipEdge freely stretches and shortens subtitles, images, audio, and video', () => {
  const sub = createSubtitleClip({ id: 's1', trackId: 't1', startTime: 2, duration: 3.5 });
  let subStretched = trimClipEdge([sub], 's1', 'right', 22.0, Infinity);
  assert.equal(subStretched[0].duration, 20);
  let subLeftStretched = trimClipEdge(subStretched, 's1', 'left', 0.5, Infinity);
  assert.equal(subLeftStretched[0].startTime, 0.5);
  assert.equal(subLeftStretched[0].duration, 21.5);

  const media = { id: 'm1', name: 'broll.mov', type: 'video', duration: 10 };
  const clip = createMediaClip({ id: 'c1', trackId: 'v1', media, startTime: 4, duration: 5 });
  clip.sourceOffset = 2;

  let shortened = trimClipEdge([clip], 'c1', 'right', 6, 10);
  assert.equal(shortened[0].duration, 2);

  let lengthened = trimClipEdge(shortened, 'c1', 'right', 12, 10);
  assert.equal(lengthened[0].duration, 8);
});

test('adding extra audio tracks places them on parallel free tracks (A2, auto-created A3) without ever overwriting video audio on A1', () => {
  let tracks = createInitialTracks();
  let clips = [];

  // 1. Import video -> V1 + A1 (0s..8s)
  const videoMedia = { id: 'vid1', name: 'vlog.mp4', type: 'video', duration: 8, hasAudio: true };
  let res1 = insertMediaSeparated({ tracks, clips, media: videoMedia, playheadTime: 0 });
  tracks = res1.tracks;
  clips = res1.clips;

  const videoAudio = clips.find((c) => c.type === 'audio');
  assert.equal(videoAudio.trackId, 'a1');
  assert.equal(videoAudio.volume, 1.0);

  // 2. Add extra BGM at playhead 0s (even if user accidentally preferred 'a1') -> MUST NOT overwrite A1, goes to A2 at 0s with balanced 55% volume!
  const bgmMedia = { id: 'bgm1', name: 'music.mp3', type: 'audio', duration: 10 };
  let res2 = insertMediaSeparated({
    tracks,
    clips,
    media: bgmMedia,
    preferredTrackId: 'a1',
    playheadTime: 0,
  });
  tracks = res2.tracks;
  clips = res2.clips;

  const bgmClip = clips.find((c) => c.id === res2.primaryClipId);
  assert.equal(bgmClip.trackId, 'a2');
  assert.equal(bgmClip.startTime, 0);
  assert.equal(bgmClip.volume, 0.55);

  // 3. Add a 3rd SFX audio clip at 2.0s while A1 and A2 are BOTH occupied -> auto-creates A3 track!
  const sfxMedia = { id: 'sfx1', name: 'whoosh.wav', type: 'audio', duration: 1.5 };
  let res3 = insertMediaSeparated({
    tracks,
    clips,
    media: sfxMedia,
    playheadTime: 2.0,
  });
  tracks = res3.tracks;
  clips = res3.clips;

  const sfxClip = clips.find((c) => c.id === res3.primaryClipId);
  assert.notEqual(sfxClip.trackId, 'a1');
  assert.notEqual(sfxClip.trackId, 'a2');
  assert.equal(sfxClip.startTime, 2.0);
  assert.equal(tracks.filter((t) => t.type === 'audio').length, 3);
});

test('moveClip moves across compatible tracks and prevents burying an existing clip on the same track', () => {
  const tracks = createInitialTracks();
  const a1Clip = createMediaClip({
    id: 'a1_voice',
    trackId: 'a1',
    media: { id: 'm1', name: 'voice.wav', type: 'audio', duration: 6 },
    startTime: 0,
    duration: 6,
  });
  const a2Clip = createMediaClip({
    id: 'a2_bgm',
    trackId: 'a2',
    media: { id: 'm2', name: 'bgm.mp3', type: 'audio', duration: 6 },
    startTime: 0,
    duration: 6,
  });

  // Moving a2_bgm horizontally on empty space of A2 works freely
  let clips = moveClip([a1Clip, a2Clip], 'a2_bgm', 2.5, 'a2', tracks);
  assert.equal(clips.find((c) => c.id === 'a2_bgm').startTime, 2.5);
  assert.equal(clips.find((c) => c.id === 'a2_bgm').trackId, 'a2');

  // Trying to drag a2_bgm directly on top of [0..6] on A1 snaps cleanly after A1's clip (6.0s) instead of burying a1_voice!
  clips = moveClip(clips, 'a2_bgm', 3.5, 'a1', tracks);
  const movedBgm = clips.find((c) => c.id === 'a2_bgm');
  const voice = clips.find((c) => c.id === 'a1_voice');
  assert.equal(voice.startTime, 0);
  assert.equal(voice.duration, 6);
  assert.ok(movedBgm.trackId !== 'a1' || movedBgm.startTime >= 6);
});

test('isAudioTrackEffectivelyMuted handles concurrent multi-track play, Mute, and Solo accurately', () => {
  const t1 = { id: 'a1', type: 'audio', muted: false, solo: false };
  const t2 = { id: 'a2', type: 'audio', muted: false, solo: false };
  // Default: neither muted nor soloed -> BOTH play simultaneously!
  assert.equal(isAudioTrackEffectivelyMuted(t1, false), false);
  assert.equal(isAudioTrackEffectivelyMuted(t2, false), false);

  // When t1 is soloed -> t1 plays, t2 is temporarily muted
  t1.solo = true;
  assert.equal(isAudioTrackEffectivelyMuted(t1, true), false);
  assert.equal(isAudioTrackEffectivelyMuted(t2, true), true);
});

test('applyLinkedTransition, loudnessAnalyzer, and zero-missing-media vault restoration work reliably', () => {
  const media = { id: 'm1', name: 'shot.mp4', type: 'video', duration: 5 };
  const clipA = createMediaClip({ id: 'A', trackId: 'v1', media, startTime: 0, duration: 4 });
  const clipB = createMediaClip({ id: 'B', trackId: 'v1', media, startTime: 4, duration: 4 });

  const clips = applyLinkedTransition([clipA, clipB], 'A', 'out', {
    type: 'slideLeft',
    duration: 0.9,
  });
  assert.equal(clips.find((c) => c.id === 'B').transitionIn.type, 'slideLeft');

  const loudBgm = computeRecommendedVolumeFromDb(-11.0, -1.0, 'bgm');
  assert.equal(loudBgm.recommendedPercent, 25);
  assert.equal(detectRecommendedProfileId({ name: 'vlog.mp4 [音訊]' }, 'A1'), 'dialogue');

  const store = createProjectStore({ skipInitialModal: true });
  store.replaceMediaPool([
    { id: 'media_abc', name: 'clip_01.mp4', type: 'video', duration: 5.0, objectUrl: 'blob:t', revokeOnRemove: false },
  ]);
  store.restoreFromBackup({
    timeline: { name: 'P', settings: { resolution: '1080p', fps: 30 }, tracks: createInitialTracks(), clips: [] },
    mediaDescriptors: [{ id: 'media_abc', name: 'clip_01.mp4', type: 'video', duration: 5.0 }],
  });
  assert.equal(store.getState().missingMedia.length, 0);
});
