// The Bluetooth connection to the treadmill, reconnecting while it is wanted.
//
// If the treadmill exposes FTMS it subscribes to Treadmill Data. Otherwise it subscribes to every
// notifying characteristic it may access and logs raw bytes, so the protocol can be decoded.

import {
  CONTROL_POINT, FTMS, MACHINE_STATUS, TREADMILL_DATA, parseTreadmillData, shortName, sig, toHex,
} from "./ftms.js";

export const DISCONNECTED = "disconnected";
export const CONNECTING = "connecting";
export const CONNECTED = "connected";

const FIRST_RETRY_MS = 3_000;
const MAX_RETRY_MS = 30_000;
const CONNECT_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 3_000;
const DATA_LOG_EVERY_MS = 10_000;

// Chrome only reveals services that were named when the device was chosen. These are the ones
// walking pads with a proprietary protocol commonly use.
const DIAGNOSTIC_SERVICES = [
  0x180a, 0x180d, 0x1814, 0xfe00, 0xfff0, 0xffe0, 0xff00, 0xffc0, 0xfba0, 0xfd00, 0xae00, 0x1910,
].map(sig).concat("6e400001-b5a3-f393-e0a9-e50e24dcca9e");

/**
 * Shows the browser's device chooser. Must be called from a click.
 * Returns null if the user closes it without choosing.
 */
export async function chooseTreadmill({ knownName = "", showAll = false } = {}) {
  const filters = [{ services: [FTMS] }];
  if (knownName) filters.push({ name: knownName });
  try {
    return await navigator.bluetooth.requestDevice({
      ...(showAll ? { acceptAllDevices: true } : { filters }),
      optionalServices: [FTMS, ...DIAGNOSTIC_SERVICES],
    });
  } catch (e) {
    if (e.name === "NotFoundError") return null;
    throw e;
  }
}

/** The previously chosen treadmill, in browsers that remember Bluetooth permissions. */
export async function rememberedTreadmill(id) {
  if (!id || !navigator.bluetooth?.getDevices) return null;
  const devices = await navigator.bluetooth.getDevices().catch(() => []);
  return devices.find((d) => d.id === id) ?? null;
}

const timeout = (promise, ms, what) => {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
  });
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
};

export class Treadmill {
  device = null;
  state = DISCONNECTED;
  ftms = false;

  #attempt = 0; // Bumped to invalidate whatever an earlier connection attempt is still doing.
  #retryMs = FIRST_RETRY_MS;
  #retryTimer = 0;
  #controlPoint = null;
  #writes = Promise.resolve();
  #lastDataLogMs = 0;
  #onLinkLost = () => {
    if (this.state !== CONNECTED) return; // A failure while connecting is handled by #open.
    this.on.log("Disconnected");
    this.#reconnectLater();
  };

  /** Handlers: state(), data(reading), log(line), services(text). */
  constructor(handlers) {
    this.on = handlers;
  }

  connect(device) {
    this.disconnect();
    this.device = device;
    device.addEventListener("gattserverdisconnected", this.#onLinkLost);
    this.#retryMs = FIRST_RETRY_MS;
    this.#open();
  }

  disconnect() {
    this.#close();
    this.device?.removeEventListener("gattserverdisconnected", this.#onLinkLost);
    this.#setState(DISCONNECTED);
  }

  // Control point commands. The machine must grant control (op 0x00) first.
  startBelt() { return this.#control(0x07); }
  pauseBelt() { return this.#control(0x08, 0x02); }
  setSpeedKmh(kmh) {
    const v = Math.round(kmh * 100);
    return this.#control(0x02, v & 0xff, v >> 8);
  }

  #setState(state, ftms = false) {
    this.state = state;
    this.ftms = ftms;
    this.on.state();
  }

  #close() {
    this.#attempt++;
    clearTimeout(this.#retryTimer);
    this.#controlPoint = null;
    this.#writes = Promise.resolve();
    // Leave CONNECTED first so the event this may fire is not taken for a lost link.
    if (this.state === CONNECTED) this.state = CONNECTING;
    this.device?.gatt.disconnect();
  }

  #reconnectLater() {
    this.#close();
    this.#setState(CONNECTING);
    this.#retryTimer = setTimeout(() => this.#open(), this.#retryMs);
    this.#retryMs = Math.min(this.#retryMs * 2, MAX_RETRY_MS);
  }

  async #open() {
    const attempt = ++this.#attempt;
    this.#setState(CONNECTING);
    this.on.log(`Connecting to ${this.device.name ?? "treadmill"}`);
    try {
      const server = await timeout(this.device.gatt.connect(), CONNECT_TIMEOUT_MS, "Connecting");
      if (attempt !== this.#attempt) return;
      this.on.log("Connected; discovering services");
      const ftms = await timeout(this.#subscribe(server, attempt), CONNECT_TIMEOUT_MS, "Service discovery");
      if (attempt !== this.#attempt) return;
      if (!server.connected) throw new Error("the treadmill disconnected");
      this.#retryMs = FIRST_RETRY_MS;
      this.#setState(CONNECTED, ftms);
    } catch (e) {
      if (attempt !== this.#attempt) return;
      this.on.log(`Connection failed: ${e.message}`);
      this.#reconnectLater();
    }
  }

  /** Subscribes to everything useful. Returns whether this is an FTMS treadmill. */
  async #subscribe(server, attempt) {
    const found = [];
    for (const service of await server.getPrimaryServices()) {
      const characteristics = await service.getCharacteristics().catch(() => []);
      found.push({ uuid: service.uuid, characteristics });
    }
    if (attempt !== this.#attempt) return false;
    this.on.services(describe(this.device, found));

    const machine = found.find((s) => s.uuid === FTMS)?.characteristics ?? [];
    const get = (uuid) => machine.find((c) => c.uuid === uuid);
    const data = get(TREADMILL_DATA);
    if (data) {
      this.on.log("FTMS treadmill found; subscribing to Treadmill Data");
      await this.#listen(data, attempt);
      for (const c of [get(CONTROL_POINT), get(MACHINE_STATUS)]) {
        if (c) await this.#listen(c, attempt).catch((e) => this.#subscribeFailed(c, e));
      }
      if (attempt === this.#attempt) this.#controlPoint = get(CONTROL_POINT) ?? null;
    } else {
      this.on.log("No FTMS service. Logging every notifying characteristic for diagnosis.");
      for (const c of found.flatMap((s) => s.characteristics)) {
        if (!c.properties.notify && !c.properties.indicate) continue;
        await this.#listen(c, attempt).catch((e) => this.#subscribeFailed(c, e));
      }
    }
    return data !== undefined;
  }

  #subscribeFailed(c, e) {
    this.on.log(`Subscribe failed for ${shortName(c.uuid)}: ${e.message}`);
  }

  async #listen(characteristic, attempt) {
    characteristic.addEventListener("characteristicvaluechanged", () => {
      if (attempt === this.#attempt) this.#onValue(characteristic.uuid, characteristic.value);
    });
    await characteristic.startNotifications();
  }

  #onValue(uuid, view) {
    if (uuid !== TREADMILL_DATA) {
      this.on.log(`${shortName(uuid)} ${toHex(view)}`);
      return;
    }
    const reading = parseTreadmillData(view);
    if (reading) this.on.data(reading);
    if (Date.now() - this.#lastDataLogMs > DATA_LOG_EVERY_MS) {
      this.#lastDataLogMs = Date.now();
      this.on.log(`0x2ACD ${toHex(view)}`);
    }
  }

  #control(...command) {
    const cp = this.#controlPoint;
    if (!cp) {
      this.on.log("No FTMS control point on this treadmill");
      return Promise.resolve();
    }
    // Bluetooth allows one write at a time, so commands queue up behind each other.
    this.#writes = this.#writes.then(async () => {
      try {
        for (const bytes of [[0x00], command]) {
          await timeout(cp.writeValueWithResponse(Uint8Array.from(bytes)), WRITE_TIMEOUT_MS, "Write");
        }
      } catch (e) {
        this.on.log(`Treadmill command failed: ${e.message}`);
      }
    });
    return this.#writes;
  }
}

function describe(device, services) {
  const lines = [`Device: ${device.name ?? "?"}`];
  for (const s of services) {
    lines.push(`Service ${shortName(s.uuid)}`);
    for (const c of s.characteristics) {
      const props = ["read", "write", "writeWithoutResponse", "notify", "indicate"].filter((p) => c.properties[p]);
      lines.push(`  Char ${shortName(c.uuid)} [${props.join(",")}]`);
    }
  }
  return lines.join("\n");
}
