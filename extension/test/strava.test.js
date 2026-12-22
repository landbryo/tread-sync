import assert from "node:assert/strict";
import test from "node:test";
import { StravaClient, uploadResult } from "../lib/strava.js";
import { NOT_CONNECTED, SyncManager } from "../lib/sync.js";

const workout = {
  id: "w1", startMs: 1_795_183_200_000, endMs: 1_795_183_320_000, zoneOffsetSec: 0, activeMs: 120_000,
  distanceM: 120, maxSpeedMps: 1, kcal: null, steps: 171, deviceName: "Pad",
  samples: [[1_795_183_200_000, 0, 1], [1_795_183_320_000, 120, 1]], pauses: [],
  stravaActivityId: null, stravaError: null,
};

const fakeSettings = (values = {}) => ({
  useMiles: true, stravaTitle: "", stravaClientId: "1", stravaClientSecret: "s",
  stravaAccessToken: "", stravaRefreshToken: "", stravaExpiresAt: 0,
  ...values,
  async save(changes) { Object.assign(this, changes); },
});

function setup(settings, saved = [workout]) {
  const map = new Map(saved.map((w) => [w.id, w]));
  const store = {
    all: async () => [...map.values()],
    get: async (id) => map.get(id) ?? null,
    save: async (w) => { map.set(w.id, w); },
  };
  const strava = new StravaClient(settings, { pollMs: 0 });
  return { map, sync: new SyncManager({ store, strava, settings, onChange() {}, log() {} }) };
}

/** Answers fetch calls from a list of [url suffix, json, status] and records the requests. */
function mockFetch(t, replies) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const [suffix, json, status = 200] = replies.shift();
    assert.ok(url.endsWith(suffix), `expected ${suffix}, got ${url}`);
    calls.push({ url, ...options });
    return new Response(JSON.stringify(json), { status });
  });
  return calls;
}

test("refreshes the token, uploads, and waits for the activity", async (t) => {
  const settings = fakeSettings({ stravaRefreshToken: "old" });
  const { map, sync } = setup(settings);
  const calls = mockFetch(t, [
    ["/oauth/token", { access_token: "a", refresh_token: "new", expires_at: 9_999_999_999 }],
    ["/uploads", { id: 5, activity_id: null, error: null }],
    ["/uploads/5", { id: 5, activity_id: 123456, error: null }],
  ]);
  await sync.syncPending();
  assert.equal(map.get("w1").stravaActivityId, 123456);
  assert.equal(settings.stravaRefreshToken, "new");
  assert.equal(calls[1].headers.Authorization, "Bearer a");
  const form = calls[1].body;
  assert.equal(form.get("trainer"), "1");
  assert.equal(form.get("name"), "Afternoon treadmill walk");
  assert.equal(form.get("file").name, "treadsync-w1.fit");
  await sync.syncPending(); // Nothing left, so no more requests.
  assert.equal(calls.length, 3);
});

test("a failed upload stays pending with its error", async (t) => {
  const { map, sync } = setup(fakeSettings({ stravaRefreshToken: "r", stravaExpiresAt: 9_999_999_999 }));
  mockFetch(t, [["/uploads", { message: "Rate Limit Exceeded" }, 429]]);
  await sync.syncPending();
  assert.equal(map.get("w1").stravaActivityId, null);
  assert.equal(map.get("w1").stravaError, "Strava HTTP 429: Rate Limit Exceeded");
});

test("without Strava the workout stays pending", async () => {
  const { map, sync } = setup(fakeSettings());
  await sync.syncPending();
  assert.equal(map.get("w1").stravaError, NOT_CONNECTED);
});

test("a duplicate counts as uploaded, other errors do not", () => {
  assert.equal(uploadResult({ error: "x.fit duplicate of <a href='/activities/1234567'>Walk</a>" }), 1234567);
  assert.throws(() => uploadResult({ error: "bad file" }), /bad file/);
  assert.equal(uploadResult({ activity_id: null, error: null }), null);
});
