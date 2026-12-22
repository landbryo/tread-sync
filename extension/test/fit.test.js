import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import test from "node:test";
import { crc, encodeFit } from "../lib/fit.js";
import { WorkoutRecorder } from "../lib/recorder.js";

test("CRC of a known input", () => {
  // CRC-16/ARC of "123456789" is 0xBB3D, which is the FIT CRC.
  assert.equal(crc(new TextEncoder().encode("123456789")), 0xbb3d);
});

test("header and CRCs are valid", () => {
  const r = new WorkoutRecorder({ zoneOffsetSec: () => -18000 });
  const t0 = 1_763_650_000_000;
  for (let s = 0; s <= 600; s++) {
    r.onData(t0 + s * 1000, {
      speedKmh: s >= 200 && s <= 230 ? 0 : 4, totalDistanceM: s, totalEnergyKcal: Math.floor(s / 20),
    });
  }
  const fit = encodeFit(r.finish());
  assert.equal(fit[0], 14);
  assert.equal(new TextDecoder().decode(fit.slice(8, 12)), ".FIT");
  assert.equal(new DataView(fit.buffer).getUint32(4, true), fit.length - 14 - 2);
  // A CRC over data including its own trailing CRC is zero.
  assert.equal(crc(fit), 0);
  assert.equal(crc(fit.slice(0, 14)), 0);

  // Set FIT_SAMPLE_OUT to a path to keep the file for checking with an external FIT reader.
  if (process.env.FIT_SAMPLE_OUT) writeFileSync(process.env.FIT_SAMPLE_OUT, fit);
});
