import assert from "node:assert/strict";
import test from "node:test";
import { ACTIVE, IDLE, PAUSED, WorkoutRecorder } from "../lib/recorder.js";

const recorder = () => new WorkoutRecorder({ zoneOffsetSec: () => 0 });

test("records a walk with a pause and stops by itself", () => {
  const r = recorder();
  const t0 = 1_700_000_000_000;
  // Belt idle with an old odometer value: ignored.
  r.onData(t0, { speedKmh: 0, totalDistanceM: 500 });
  assert.equal(r.phase, IDLE);
  // Walk 5 minutes at 3.6 km/h (1 m/s), distance reported by the treadmill.
  for (let s = 1; s <= 300; s++) r.onData(t0 + s * 1000, { speedKmh: 3.6, totalDistanceM: 500 + s - 1 });
  // Stop for 30 s, then walk 60 s more, with the counter reset to zero (as many pads do).
  r.onData(t0 + 301_000, { speedKmh: 0, totalDistanceM: 799 });
  assert.equal(r.phase, PAUSED);
  for (let s = 331; s <= 390; s++) r.onData(t0 + s * 1000, { speedKmh: 3.6, totalDistanceM: s - 331 });
  r.onData(t0 + 391_000, { speedKmh: 0, totalDistanceM: 59 });
  assert.equal(r.tick(t0 + 391_000 + 60_000), null);
  const w = r.tick(t0 + 391_000 + 120_000);
  assert.equal(w.distanceM, 299 + 59);
  assert.deepEqual(w.pauses, [[t0 + 301_000, t0 + 331_000]]);
  assert.equal(w.startMs, t0 + 1_000);
  assert.equal(w.endMs, t0 + 390_000);
  assert.ok(Math.abs(w.activeMs - 360_000) <= 2_000);
  assert.equal(w.steps, Math.round(358 / 0.7));
  assert.equal(r.phase, IDLE);
});

test("split packets do not lose time", () => {
  // Like FitShow FTMS modules: a speed packet, then a distance-only packet half a second later.
  const r = recorder();
  for (let s = 0; s <= 900; s++) {
    r.onData(s * 1000, { speedKmh: 3.6 });
    r.onData(s * 1000 + 500, { totalDistanceM: 100 + s });
  }
  const w = r.finish();
  assert.equal(w.activeMs, 900_000);
  assert.ok(Math.abs(w.distanceM - 900) <= 1);
});

const walk = (r, seconds) => {
  for (let s = 0; s <= seconds; s++) r.onData(s * 1000, { speedKmh: 3.6 });
};

test("integrates speed when no distance is reported", () => {
  const r = recorder();
  walk(r, 120);
  assert.ok(Math.abs(r.finish().distanceM - 120) <= 0.5);
});

test("a workout that is too short is dropped", () => {
  const r = recorder();
  walk(r, 10);
  assert.equal(r.finish(), null);
});

test("losing the link finishes the workout", () => {
  const r = recorder();
  walk(r, 120);
  r.onLinkLost(125_000);
  assert.equal(r.tick(200_000), null);
  assert.ok(r.tick(240_001));
});

test("a workout in progress survives being saved and restored", () => {
  const before = recorder();
  walk(before, 120);
  const saved = JSON.parse(JSON.stringify(before.state));

  const after = recorder();
  after.restore(saved, 150_000);
  assert.equal(after.phase, PAUSED);
  for (let s = 160; s <= 200; s++) after.onData(s * 1000, { speedKmh: 3.6 });
  assert.equal(after.phase, ACTIVE);
  const w = after.finish();
  assert.equal(w.id, before.finish().id);
  assert.deepEqual(w.pauses, [[120_000, 160_000]]);
  assert.equal(w.endMs, 200_000);
  assert.ok(w.distanceM > 155 && w.distanceM < 170);
});
