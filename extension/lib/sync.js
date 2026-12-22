// Uploads saved workouts to Strava, remembering what already succeeded.

import { encodeFit } from "./fit.js";
import { autoTitle, formatDistance, formatSpeed } from "./format.js";
import { avgSpeedMps } from "./recorder.js";

export const NOT_CONNECTED = "Strava not connected";

export const workoutTitle = (w, settings) =>
  settings.stravaTitle.trim() || autoTitle(w.startMs, w.zoneOffsetSec);

function describe(w, miles) {
  const steps = w.steps === null ? "" : `, about ${w.steps} steps`;
  return `${formatDistance(w.distanceM, miles)} at ${formatSpeed(avgSpeedMps(w) * 3.6, miles)} average${steps}, ` +
    `on ${w.deviceName || "walking pad"}. Recorded with Tread Sync.`;
}

export class SyncManager {
  #queue = Promise.resolve();

  /** onChange runs after a workout's sync status changes; log takes one line of text. */
  constructor({ store, strava, settings, onChange, log }) {
    Object.assign(this, { store, strava, settings, onChange, log });
  }

  /** Uploads one workout. Calls run one at a time, so a workout is never uploaded twice at once. */
  sync(id) {
    const run = this.#queue.then(() => this.#syncNow(id));
    this.#queue = run.catch((e) => this.log(`Sync error: ${e.message}`));
    return this.#queue;
  }

  async syncPending() {
    const pending = (await this.store.all()).filter((w) => !w.stravaActivityId);
    await Promise.all(pending.map((w) => this.sync(w.id)));
  }

  async #syncNow(id) {
    const w = await this.store.get(id);
    if (!w || w.stravaActivityId) return;
    let result;
    if (!this.strava.isConnected) {
      result = { stravaError: NOT_CONNECTED };
    } else {
      try {
        const stravaActivityId = await this.strava.upload(encodeFit(w), {
          name: workoutTitle(w, this.settings),
          description: describe(w, this.settings.useMiles),
          externalId: `treadsync-${w.id}.fit`,
        });
        this.log(`Uploaded to Strava: activity ${stravaActivityId}`);
        result = { stravaActivityId, stravaError: null };
      } catch (e) {
        this.log(`Strava error: ${e.message}`);
        result = { stravaError: e.message };
      }
    }
    if (!(await this.store.get(id))) return; // Deleted while uploading.
    await this.store.save({ ...w, ...result });
    await this.onChange();
  }
}
