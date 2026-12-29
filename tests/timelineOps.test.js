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
  assert.equal(left.startTime, 2);
  assert.equal(left.duration, 3);
  assert.equal(left.sourceOffset, 1.5);
  assert.equal(left.transitionIn.type, 'fade');
  assert.equal(left.transitionOut.type, 'none');

  assert.equal(right.id, 'c2');
  assert.equal(right.startTime, 5);
  assert.equal(right.duration, 5);
  assert.equal(right.sourceOffset, 4.5);
  assert.equal(right.transitionIn.type, 'none');
  assert.equal(right.transitionOut.type, 'dissolve');
});

test('trimClipEdge respects source media boundaries on both left and right handles', () => {
  const media = { id: 'm1', name: 'broll.mov', type: 'video', duration: 10 };
  const clip = createMediaClip({ id: 'c1', trackId: 'v1', media, startTime: 4, duration: 5 });
  clip.sourceOffset = 2;

  let updated = trimClipEdge([clip], 'c1', 'left', -1, 10);
  assert.equal(updated[0].startTime, 2);
  assert.equal(updated[0].sourceOffset, 0);
  assert.equal(updated[0].duration, 7);

  updated = trimClipEdge(updated, 'c1', 'right', 20, 10);
  assert.equal(updated[0].duration, 10);
});

test('deleteClip supports both standard gap delete and DaVinci Ripple Delete', () => {
  const c1 = createSubtitleClip({ id: 's1', trackId: 't1', startTime: 0, duration: 2 });
  const c2 = createSubtitleClip({ id: 's2', trackId: 't1', startTime: 2, duration: 3 });
  const c3 = createSubtitleClip({ id: 's3', trackId: 't1', startTime: 6, duration: 4 });

  const normal = deleteClip([c1, c2, c3], 's2', { ripple: false });
  assert.equal(normal.find((c) => c.id === 's3').startTime, 6);

  const rippled = deleteClip([c1, c2, c3], 's2', { ripple: true });
  assert.equal(rippled.find((c) => c.id === 's3').startTime, 3);
});

test('addTrack and removeTrack manage dynamic multi-track hierarchy cleanly', () => {
  let tracks = createInitialTracks();
  tracks = addTrack(tracks, 'subtitle');
  assert.equal(tracks[0].type, 'subtitle');
  assert.match(tracks[0].name, /^T2/);

  tracks = addTrack(tracks, 'video');
  const firstVideoIdx = tracks.findIndex((t) => t.type === 'video');
  assert.match(tracks[firstVideoIdx].name, /^V3/);

  tracks = addTrack(tracks, 'audio');
  assert.match(tracks[tracks.length - 1].name, /^A3/);

  const clipOnA1 = createMediaClip({
    id: 'ca1',
    trackId: 'a1',
    media: { id: 'm', name: 's.mp3', type: 'audio', duration: 3 },
  });
  const res = removeTrack(tracks, [clipOnA1], 'a1');
  assert.equal(res.removed, true);
  assert.equal(res.tracks.some((t) => t.id === 'a1'), false);
  assert.equal(res.clips.length, 0);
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
  const vClip = res.clips.find((c) => c.type === 'video');
  const aClip = res.clips.find((c) => c.type === 'audio');
  assert.ok(vClip);
  assert.ok(aClip);
  assert.equal(vClip.trackId, 'v1');
  assert.equal(aClip.trackId, 'a1');
  assert.equal(vClip.startTime, 2.0);
  assert.equal(aClip.startTime, 2.0);
  assert.equal(vClip.duration, 9.5);
  assert.equal(aClip.duration, 9.5);
  assert.equal(vClip.linkedGroupId, aClip.linkedGroupId);
});

test('applyLinkedTransition echoes previous clip tail transitionOut and next clip head transitionIn', () => {
  const media = { id: 'm1', name: 'shot.mp4', type: 'video', duration: 5 };
  const clipA = createMediaClip({ id: 'A', trackId: 'v1', media, startTime: 0, duration: 4 });
  const clipB = createMediaClip({ id: 'B', trackId: 'v1', media, startTime: 4, duration: 4 });

  // 1. Set tail transition on Clip A -> Clip B's head automatically mirrors it!
  let clips = applyLinkedTransition([clipA, clipB], 'A', 'out', {
    type: 'slideLeft',
    duration: 0.9,
  });
  assert.equal(clips.find((c) => c.id === 'A').transitionOut.type, 'slideLeft');
  assert.equal(clips.find((c) => c.id === 'B').transitionIn.type, 'slideLeft');
  assert.equal(clips.find((c) => c.id === 'B').transitionIn.duration, 0.9);

  // 2. Change head transition on Clip B -> Clip A's tail automatically updates to match!
  clips = applyLinkedTransition(clips, 'B', 'in', {
    type: 'irisCircle',
    duration: 1.2,
  });
  assert.equal(clips.find((c) => c.id === 'A').transitionOut.type, 'irisCircle');
  assert.equal(clips.find((c) => c.id === 'A').transitionOut.duration, 1.2);
});

test('createSubtitleClip supports strokeEnabled toggle and omits background box by default', () => {
  const sub = createSubtitleClip({ text: '無底框乾淨字幕' });
  assert.equal(sub.subtitleStyle.strokeEnabled, true);
  assert.equal('bgOpacity' in sub.subtitleStyle, false);
});

test('findSnapTime and projectStore Undo/Redo work reliably', () => {
  const store = createProjectStore({ skipInitialModal: true });
  store.commitTimeline((draft) => {
    draft.clips.push(createSubtitleClip({ id: 'sub1', startTime: 0, duration: 3, text: '哈囉' }));
  });
  assert.equal(getProjectDuration(store.getState().timeline.clips), 3);

  store.undo();
  assert.equal(store.getState().timeline.clips.length, 0);

  store.redo();
  assert.equal(store.getState().timeline.clips.length, 1);

  const snap = findSnapTime(store.getState().timeline.clips, 3.08, 0, { thresholdSeconds: 0.2 });
  assert.equal(snap.snapped, true);
  assert.equal(snap.time, 3);
});
