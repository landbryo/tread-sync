// Bluetooth Fitness Machine Service (FTMS): UUIDs and the Treadmill Data decoder.

const SIG_SUFFIX = "-0000-1000-8000-00805f9b34fb";
export const sig = (short) => short.toString(16).padStart(8, "0") + SIG_SUFFIX;

export const FTMS = sig(0x1826);
export const TREADMILL_DATA = sig(0x2acd);
export const CONTROL_POINT = sig(0x2ad9);
export const MACHINE_STATUS = sig(0x2ada);

export const shortName = (uuid) =>
  uuid.endsWith(SIG_SUFFIX) ? "0x" + uuid.slice(4, 8).toUpperCase() : uuid;

export const toHex = (view) =>
  Array.from(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), (b) =>
    b.toString(16).padStart(2, "0").toUpperCase()).join(" ");

/**
 * Parses the Treadmill Data characteristic (0x2ACD), little endian, from a DataView.
 *
 * Flag bit 0 ("More Data") is inverted: when it is 0, Instantaneous Speed is present.
 * Treadmills may split a reading across several notifications, so any field can be null.
 * Returns null when the packet is too short to hold the flags.
 */
export function parseTreadmillData(view) {
  if (view.byteLength < 2) return null;
  const d = {
    speedKmh: null, avgSpeedKmh: null, totalDistanceM: null, inclinePct: null,
    totalEnergyKcal: null, heartRate: null, elapsedS: null,
  };
  const flags = view.getUint16(0, true);
  let at = 2;
  // Returns the offset of the next n bytes; DataView throws RangeError if they are not there.
  const take = (n) => (at += n) - n;
  const u8 = () => view.getUint8(take(1));
  const u16 = () => view.getUint16(take(2), true);
  const s16 = () => view.getInt16(take(2), true);
  try {
    if (!(flags & 0x0001)) d.speedKmh = u16() / 100;
    if (flags & 0x0002) d.avgSpeedKmh = u16() / 100;
    if (flags & 0x0004) {
      const low = u16();
      d.totalDistanceM = low | (u8() << 16);
    }
    if (flags & 0x0008) {
      d.inclinePct = s16() / 10;
      take(2); // ramp angle
    }
    if (flags & 0x0010) take(4); // elevation gain, positive and negative
    if (flags & 0x0020) take(1); // instantaneous pace
    if (flags & 0x0040) take(1); // average pace
    if (flags & 0x0080) {
      const kcal = u16();
      d.totalEnergyKcal = kcal === 0xffff ? null : kcal;
      take(3); // energy per hour (u16) and per minute (u8)
    }
    if (flags & 0x0100) d.heartRate = u8() || null;
    if (flags & 0x0200) take(1); // metabolic equivalent
    if (flags & 0x0400) d.elapsedS = u16();
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    // Truncated packet: keep the fields decoded so far.
  }
  return d;
}
