import assert from "node:assert/strict";
import test from "node:test";
import { parseTreadmillData, shortName, sig, toHex } from "../lib/ftms.js";

const view = (...bytes) => new DataView(Uint8Array.from(bytes).buffer);

test("speed, distance, energy and elapsed time", () => {
  // flags: distance (0x04) | energy (0x80) | elapsed (0x400); bit 0 clear so speed is present
  const d = parseTreadmillData(view(
    0x84, 0x04,
    0x5e, 0x01, // speed 3.50 km/h
    0xe8, 0x03, 0x00, // distance 1000 m
    0x2a, 0x00, 0xff, 0xff, 0xff, // energy 42 kcal, per hour/minute n/a
    0x3c, 0x00, // elapsed 60 s
  ));
  assert.equal(d.speedKmh, 3.5);
  assert.equal(d.totalDistanceM, 1000);
  assert.equal(d.totalEnergyKcal, 42);
  assert.equal(d.elapsedS, 60);
  assert.equal(d.inclinePct, null);
});

test("the More Data flag means no speed", () => {
  const d = parseTreadmillData(view(0x05, 0x00, 0x10, 0x00, 0x01));
  assert.equal(d.speedKmh, null);
  assert.equal(d.totalDistanceM, 65552);
});

test("incline and pace are skipped correctly", () => {
  // speed | incline (0x08) | inst pace (0x20) | heart rate (0x100)
  const d = parseTreadmillData(view(
    0x28, 0x01,
    0xc8, 0x00, // 2.00 km/h
    0xf6, 0xff, 0, 0, // incline -1.0 %, ramp
    0x05, // pace
    0x64, // HR 100
  ));
  assert.equal(d.speedKmh, 2);
  assert.equal(d.inclinePct, -1);
  assert.equal(d.heartRate, 100);
});

test("a truncated packet keeps the decoded fields", () => {
  const d = parseTreadmillData(view(0x04, 0x00, 0x2c, 0x01, 0x10));
  assert.equal(d.speedKmh, 3);
  assert.equal(d.totalDistanceM, null);
});

test("too short", () => assert.equal(parseTreadmillData(view(0x00)), null));

test("names and hex", () => {
  assert.equal(shortName(sig(0x2acd)), "0x2ACD");
  assert.equal(toHex(view(0x0a, 0xff)), "0A FF");
});
