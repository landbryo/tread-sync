// Writes a minimal FIT activity file (file_id, events, records, lap, session, activity) for an
// indoor treadmill walk. Strava, Garmin Connect and most other services accept it.

import { avgSpeedMps, elapsedMs } from "./recorder.js";

const FIT_EPOCH_OFFSET_S = 631_065_600; // 1989-12-31T00:00:00Z

const ENUM = 0x00;
const UINT16 = 0x84;
const UINT32 = 0x86;
const UINT32Z = 0x8c;

const SPORT_WALKING = 11;
const SUB_SPORT_TREADMILL = 1;
const EVENT_TIMER = 0;
const EVENT_SESSION = 8;
const EVENT_LAP = 9;
const EVENT_ACTIVITY = 26;
const START = 0;
const STOP = 1;
const STOP_ALL = 4;

export const fitTime = (epochMs) => Math.floor(epochMs / 1000) - FIT_EPOCH_OFFSET_S;

class LeWriter {
  bytes = [];
  u8(...values) { for (const v of values) this.bytes.push(v & 0xff); }
  u16(...values) { for (const v of values) this.u8(v, v >>> 8); }
  u32(...values) { for (const v of values) this.u8(v, v >>> 8, v >>> 16, v >>> 24); }

  /** Definition message. Each field is [number, size, type]. */
  define(local, global, fields) {
    this.u8(0x40 | local, 0, 0);
    this.u16(global);
    this.u8(fields.length, ...fields.flat());
  }
}

/** Encodes a workout from WorkoutRecorder.finish() and returns the file as a Uint8Array. */
export function encodeFit(w) {
  const out = new LeWriter();
  const start = fitTime(w.startMs);
  const end = fitTime(w.endMs);
  const timer = Math.round(w.activeMs);
  const elapsed = Math.max(elapsedMs(w), timer);
  const dist100 = Math.round(w.distanceM * 100);
  const avg = Math.min(Math.round(avgSpeedMps(w) * 1000), 0xfffe);
  const max = Math.min(Math.round(w.maxSpeedMps * 1000), 0xfffe);
  const calories = w.kcal === null ? 0xffff : Math.min(w.kcal, 0xfffe);
  const cycles = w.steps === null ? 0xffffffff : Math.floor(w.steps / 2);

  // file_id (global 0)
  out.define(0, 0, [[0, 1, ENUM], [1, 2, UINT16], [2, 2, UINT16], [3, 4, UINT32Z], [4, 4, UINT32]]);
  out.u8(0, 4); out.u16(255, 1); out.u32(Math.max(start, 1), start);

  // event (global 21) and record (global 20), interleaved in time order
  out.define(1, 21, [[253, 4, UINT32], [0, 1, ENUM], [1, 1, ENUM]]);
  out.define(2, 20, [[253, 4, UINT32], [5, 4, UINT32], [6, 2, UINT16]]);
  const event = (t, type) => { out.u8(1); out.u32(t); out.u8(EVENT_TIMER, type); };

  event(start, START);
  let p = 0;
  for (const [tMs, distanceM, speedMps] of w.samples) {
    for (; p < w.pauses.length && w.pauses[p][1] <= tMs; p++) {
      event(fitTime(w.pauses[p][0]), STOP_ALL);
      event(fitTime(w.pauses[p][1]), START);
    }
    out.u8(2);
    out.u32(fitTime(tMs), Math.round(distanceM * 100));
    out.u16(Math.min(Math.round(speedMps * 1000), 0xfffe));
  }
  event(end, STOP_ALL);

  // lap (global 19)
  out.define(3, 19, [
    [254, 2, UINT16], [253, 4, UINT32], [0, 1, ENUM], [1, 1, ENUM],
    [2, 4, UINT32], [7, 4, UINT32], [8, 4, UINT32], [9, 4, UINT32],
    [11, 2, UINT16], [13, 2, UINT16], [14, 2, UINT16], [25, 1, ENUM], [39, 1, ENUM],
  ]);
  out.u8(3);
  out.u16(0); out.u32(end); out.u8(EVENT_LAP, STOP);
  out.u32(start, elapsed, timer, dist100);
  out.u16(calories, avg, max); out.u8(SPORT_WALKING, SUB_SPORT_TREADMILL);

  // session (global 18)
  out.define(4, 18, [
    [254, 2, UINT16], [253, 4, UINT32], [0, 1, ENUM], [1, 1, ENUM],
    [2, 4, UINT32], [5, 1, ENUM], [6, 1, ENUM], [7, 4, UINT32],
    [8, 4, UINT32], [9, 4, UINT32], [10, 4, UINT32], [11, 2, UINT16],
    [14, 2, UINT16], [15, 2, UINT16], [25, 2, UINT16], [26, 2, UINT16],
  ]);
  out.u8(4);
  out.u16(0); out.u32(end); out.u8(EVENT_SESSION, STOP);
  out.u32(start); out.u8(SPORT_WALKING, SUB_SPORT_TREADMILL);
  out.u32(elapsed, timer, dist100, cycles);
  out.u16(calories, avg, max, 0, 1);

  // activity (global 34)
  out.define(5, 34, [
    [253, 4, UINT32], [0, 4, UINT32], [1, 2, UINT16], [2, 1, ENUM],
    [3, 1, ENUM], [4, 1, ENUM], [5, 4, UINT32],
  ]);
  out.u8(5);
  out.u32(end, timer); out.u16(1); out.u8(0, EVENT_ACTIVITY, STOP);
  out.u32(end + w.zoneOffsetSec);

  const file = new LeWriter();
  file.u8(14, 0x20); file.u16(2132); file.u32(out.bytes.length);
  file.u8(...[...".FIT"].map((c) => c.charCodeAt(0)));
  file.u16(crc(file.bytes));
  file.bytes = file.bytes.concat(out.bytes);
  file.u16(crc(file.bytes));
  return Uint8Array.from(file.bytes);
}

const CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
];

export function crc(bytes) {
  let crc = 0;
  for (const b of bytes) {
    crc = (crc >> 4) ^ CRC_TABLE[crc & 0xf] ^ CRC_TABLE[b & 0xf];
    crc = (crc >> 4) ^ CRC_TABLE[crc & 0xf] ^ CRC_TABLE[b >> 4];
  }
  return crc;
}
