// Settings, saved workouts and the workout in progress, all in chrome.storage.local.

const DEFAULTS = {
  deviceId: "",
  deviceBluetoothName: "", // as advertised, used to find it again
  deviceName: "", // as shown, editable
  keepReconnecting: true,
  useMiles: true,
  strideCm: 70,
  autoStopMin: 2,
  stravaTitle: "", // blank means automatic ("Morning treadmill walk")
  stravaClientId: "",
  stravaClientSecret: "",
  stravaAccessToken: "",
  stravaRefreshToken: "",
  stravaExpiresAt: 0,
  stravaAthlete: "",
};

const area = () => chrome.storage.local;

/** In-memory copy of the settings; call load() once, then read properties directly. */
export const settings = {
  ...DEFAULTS,
  async load() {
    Object.assign(this, (await area().get("settings")).settings);
  },
  async save(changes) {
    Object.assign(this, changes);
    const values = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, this[k]]));
    await area().set({ settings: values });
  },
};

const PREFIX = "workout:";

export const workouts = {
  async all() {
    const items = await area().get(null);
    return Object.entries(items)
      .filter(([key]) => key.startsWith(PREFIX))
      .map(([, w]) => w)
      .sort((a, b) => b.startMs - a.startMs);
  },
  async get(id) {
    return (await area().get(PREFIX + id))[PREFIX + id] ?? null;
  },
  save: (w) => area().set({ [PREFIX + w.id]: w }),
  delete: (id) => area().remove(PREFIX + id),
};

/** The workout being recorded, saved now and then so closing the tab does not lose it. */
export const inProgress = {
  load: async () => (await area().get("inProgress")).inProgress ?? null,
  save: (state) => area().set({ inProgress: state }),
  clear: () => area().remove("inProgress"),
};
