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
} from '../src/core/timelineOps.js';
import { createProjectStore } from '../src/core/projectStore.js';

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
  assert.equal(right.sourceOffset, 4.5); // 1.5 + 3.0s
  assert.equal(right.transitionIn.type, 'none');
  assert.equal(right.transitionOut.type, 'dissolve');
});

test('trimClipEdge respects source media boundaries on both left and right handles', () => {
  const media = { id: 'm1', name: 'broll.mov', type: 'video', duration: 10 };
  const clip = createMediaClip({ id: 'c1', trackId: 'v1', media, startTime: 4, duration: 5 });
  clip.sourceOffset = 2; // covers [2s, 7s] of 10s source

  // Try trimming left handle 5 seconds earlier -> should clamp at sourceOffset = 0 (startTime = 2)
  let updated = trimClipEdge([clip], 'c1', 'left', -1, 10);
  assert.equal(updated[0].startTime, 2);
  assert.equal(updated[0].sourceOffset, 0);
  assert.equal(updated[0].duration, 7);

  // Try trimming right handle beyond 10s source -> should clamp at duration = 10s (end = 12)
  updated = trimClipEdge(updated, 'c1', 'right', 20, 10);
  assert.equal(updated[0].duration, 10);
});

test('deleteClip supports both standard gap delete and DaVinci Ripple Delete', () => {
  const c1 = createSubtitleClip({ id: 's1', trackId: 't1', startTime: 0, duration: 2 });
  const c2 = createSubtitleClip({ id: 's2', trackId: 't1', startTime: 2, duration: 3 });
  const c3 = createSubtitleClip({ id: 's3', trackId: 't1', startTime: 6, duration: 4 });
  const otherTrack = createMediaClip({
    id: 'a1_c',
    trackId: 'a1',
    media: { id: 'm2', name: 'bgm.mp3', type: 'audio', duration: 10 },
    startTime: 5,
    duration: 5,
  });

  // Standard delete leaves c3 at 6s
  const normal = deleteClip([c1, c2, c3, otherTrack], 's2', { ripple: false });
  assert.equal(normal.find((c) => c.id === 's3').startTime, 6);

  // Ripple delete shifts c3 earlier by c2.duration (3s -> 3s) without affecting track a1
  const rippled = deleteClip([c1, c2, c3, otherTrack], 's2', { ripple: true });
  assert.equal(rippled.find((c) => c.id === 's3').startTime, 3);
  assert.equal(rippled.find((c) => c.id === 'a1_c').startTime, 5);
});

test('findSnapTime snaps to playhead and adjacent clip edges within threshold', () => {
  const c1 = createSubtitleClip({ id: 's1', trackId: 't1', startTime: 0, duration: 4 });
  const res1 = findSnapTime([c1], 4.12, 8.0, { thresholdSeconds: 0.2 });
  assert.equal(res1.snapped, true);
  assert.equal(res1.time, 4);

  const res2 = findSnapTime([c1], 7.91, 8.0, { thresholdSeconds: 0.2 });
  assert.equal(res2.snapped, true);
  assert.equal(res2.time, 8);
});

test('projectStore supports Undo and Redo across timeline edits', () => {
  const store = createProjectStore();
  store.commitTimeline((draft) => {
    draft.clips.push(createSubtitleClip({ id: 'sub1', startTime: 0, duration: 3, text: '哈囉' }));
  });
  assert.equal(store.getState().timeline.clips.length, 1);
  assert.equal(getProjectDuration(store.getState().timeline.clips), 3);

  store.commitTimeline((draft) => {
    draft.clips[0].subtitleStyle.text = '修改後字幕';
  });
  assert.equal(store.getState().timeline.clips[0].subtitleStyle.text, '修改後字幕');

  store.undo();
  assert.equal(store.getState().timeline.clips[0].subtitleStyle.text, '哈囉');

  store.redo();
  assert.equal(store.getState().timeline.clips[0].subtitleStyle.text, '修改後字幕');
});
