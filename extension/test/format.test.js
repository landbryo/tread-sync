import assert from "node:assert/strict";
import test from "node:test";
import { autoTitle, formatDistance, formatDuration, formatSpeed } from "../lib/format.js";

test("imperial and metric", () => {
  assert.equal(formatDistance(1609.344, true), "1.00 mi");
  assert.equal(formatDistance(1609.344, false), "1.61 km");
  assert.equal(formatSpeed(4.02336, true), "2.5 mph");
  assert.equal(formatSpeed(4, false), "4.0 km/h");
});

test("durations", () => {
  assert.equal(formatDuration(59_999), "0:59");
  assert.equal(formatDuration(900_000), "15:00");
  assert.equal(formatDuration(3_723_000), "1:02:03");
});

test("the automatic title uses the local hour", () => {
  // 2026-11-20 14:00 UTC is 09:00 at UTC-5.
  const t = 1_795_183_200_000;
  assert.equal(autoTitle(t, -5 * 3600), "Morning treadmill walk");
  assert.equal(autoTitle(t, 0), "Afternoon treadmill walk");
  assert.equal(autoTitle(t, 9 * 3600), "Night treadmill walk");
});
