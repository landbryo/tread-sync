// Turns a stream of treadmill readings into workouts, with no user interaction.

export const IDLE = "idle";
export const ACTIVE = "active";
export const PAUSED = "paused";

const MOVING_KMH = 0.3;
const MIN_ACTIVE_MS = 60_000;
const MIN_DISTANCE_M = 20;
const MAX_DISTANCE_JUMP_M = 50;
const MAX_ENERGY_JUMP_KCAL = 25;

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

/**
 * Converts a treadmill's running total into an increment, surviving the counter resetting to
 * zero (many walking pads reset when the belt stops) and ignoring implausible jumps.
 */
function delta(prev, value, maxJump) {
  if (prev === null) return 0;
  const d = value - prev;
  if (d < 0) return value <= maxJump ? value : 0;
  return d > maxJump ? 0 : d;
}

const idleState = () => ({
  phase: IDLE, id: "",
  startMs: 0, lastMs: 0, lastSpeedMs: 0, lastMovingMs: 0, pauseStartMs: 0,
  activeMs: 0, distanceM: 0, kcal: 0, maxSpeedMps: 0, speedKmh: 0,
  sawEnergy: false, sawTreadmillDistance: false,
  lastTotalDistanceM: null, lastTotalKcal: null,
  samples: [], pauses: [],
});

/**
 * A workout starts when the belt moves, pauses when it stops, and finishes once it has been
 * stopped (or the treadmill unreachable) for autoStopMs().
 *
 * All state lives in the plain object `state`, so a workout in progress can be saved and
 * restored if the tab is closed or reloaded.
 */
export class WorkoutRecorder {
  constructor({
    autoStopMs = () => 120_000,
    strideM = () => 0.7,
    zoneOffsetSec = (ms) => -new Date(ms).getTimezoneOffset() * 60,
  } = {}) {
    Object.assign(this, { autoStopMs, strideM, zoneOffsetSec });
    this.deviceName = "";
    this.state = idleState();
  }

  get phase() {
    return this.state.phase;
  }

  /** Continues a saved workout, paused at its last reading until the treadmill reconnects. */
  restore(state, nowMs) {
    this.state = state;
    this.onLinkLost(nowMs);
  }

  onData(nowMs, d) {
    const speed = d.speedKmh ?? null;
    if (this.phase === IDLE) {
      if (speed === null || speed < MOVING_KMH) return;
      this.#begin(nowMs, d);
    }
    const s = this.state;
    s.lastMs = nowMs;

    if (d.totalDistanceM != null) {
      s.sawTreadmillDistance = true;
      s.distanceM += delta(s.lastTotalDistanceM, d.totalDistanceM, MAX_DISTANCE_JUMP_M);
      s.lastTotalDistanceM = d.totalDistanceM;
    }
    if (d.totalEnergyKcal != null) {
      s.sawEnergy = true;
      s.kcal += delta(s.lastTotalKcal, d.totalEnergyKcal, MAX_ENERGY_JUMP_KCAL);
      s.lastTotalKcal = d.totalEnergyKcal;
    }
    // Treadmills often split one reading across packets and only some carry speed.
    // Measure time between speed-bearing packets so the others don't swallow it.
    if (speed === null) return;
    const dt = clamp(nowMs - s.lastSpeedMs, 0, 5_000);
    s.lastSpeedMs = nowMs;
    s.speedKmh = speed;
    const moving = speed >= MOVING_KMH;
    const mps = speed / 3.6;

    if (s.phase === ACTIVE) {
      s.activeMs += dt;
      if (!s.sawTreadmillDistance) s.distanceM += (mps * dt) / 1000;
      if (moving) {
        s.lastMovingMs = nowMs;
        s.maxSpeedMps = Math.max(s.maxSpeedMps, mps);
        this.#addSample(nowMs, mps);
      } else {
        s.phase = PAUSED;
        s.pauseStartMs = nowMs;
        this.#addSample(nowMs, 0, true);
      }
    } else if (moving) {
      s.pauses.push([s.pauseStartMs, nowMs]);
      s.phase = ACTIVE;
      s.lastMovingMs = nowMs;
      this.#addSample(nowMs, mps, true);
    }
  }

  /** The connection dropped: treat it as a pause so auto-stop can finish the workout. */
  onLinkLost(nowMs) {
    const s = this.state;
    if (s.phase === ACTIVE) {
      s.phase = PAUSED;
      s.pauseStartMs = Math.min(s.lastMs, nowMs);
    }
    s.speedKmh = 0;
  }

  /** Call about once a second. Returns a finished workout when auto-stop fires. */
  tick(nowMs) {
    const s = this.state;
    if (s.phase === IDLE) return null;
    const since = s.phase === PAUSED ? s.pauseStartMs : s.lastMs;
    return nowMs - since >= this.autoStopMs() ? this.finish() : null;
  }

  /** Ends the current workout now. Returns null when nothing (or too little) was recorded. */
  finish() {
    const s = this.state;
    if (s.phase === IDLE) return null;
    this.state = idleState();
    if (s.activeMs < MIN_ACTIVE_MS || s.distanceM < MIN_DISTANCE_M) return null;
    return {
      id: s.id,
      startMs: s.startMs,
      endMs: s.lastMovingMs,
      zoneOffsetSec: this.zoneOffsetSec(s.startMs),
      activeMs: s.activeMs,
      distanceM: s.distanceM,
      maxSpeedMps: s.maxSpeedMps,
      kcal: s.sawEnergy ? Math.round(s.kcal) : null,
      steps: this.#steps(s, null),
      deviceName: this.deviceName,
      samples: s.samples.filter(([tMs]) => tMs <= s.lastMovingMs), // [tMs, distanceM, speedMps]
      pauses: s.pauses, // [startMs, endMs]
      stravaActivityId: null,
      stravaError: null,
    };
  }

  snapshot() {
    const s = this.state;
    return {
      phase: s.phase,
      speedKmh: s.speedKmh,
      distanceM: s.distanceM,
      activeMs: s.activeMs,
      steps: this.#steps(s, 0),
      kcal: s.sawEnergy ? Math.round(s.kcal) : null,
    };
  }

  #steps(s, fallback) {
    const stride = this.strideM();
    return stride > 0 ? Math.round(s.distanceM / stride) : fallback;
  }

  #begin(nowMs, d) {
    this.state = {
      ...idleState(),
      phase: ACTIVE,
      id: crypto.randomUUID(),
      startMs: nowMs, lastMs: nowMs, lastSpeedMs: nowMs, lastMovingMs: nowMs,
      lastTotalDistanceM: d.totalDistanceM ?? null,
      lastTotalKcal: d.totalEnergyKcal ?? null,
      samples: [[nowMs, 0, d.speedKmh / 3.6]],
    };
  }

  #addSample(nowMs, mps, force = false) {
    const { samples, distanceM } = this.state;
    const lastMs = samples.at(-1)[0];
    if (nowMs <= lastMs || (!force && nowMs - lastMs < 1_000)) return;
    samples.push([nowMs, distanceM, mps]);
  }
}

export const elapsedMs = (w) => w.endMs - w.startMs;
export const avgSpeedMps = (w) => (w.activeMs > 0 ? w.distanceM / (w.activeMs / 1000) : 0);
