const METERS_PER_MILE = 1609.344;

/** Distance as a number in the chosen unit, e.g. "1.44". */
export const distanceValue = (meters, miles) => (meters / (miles ? METERS_PER_MILE : 1000)).toFixed(2);
export const distanceUnit = (miles) => (miles ? "mi" : "km");
export const formatDistance = (meters, miles) => `${distanceValue(meters, miles)} ${distanceUnit(miles)}`;

export const speedInUnit = (kmh, miles) => (miles ? (kmh * 1000) / METERS_PER_MILE : kmh);
export const speedValue = (kmh, miles) => speedInUnit(kmh, miles).toFixed(1);
export const speedUnit = (miles) => (miles ? "mph" : "km/h");
export const formatSpeed = (kmh, miles) => `${speedValue(kmh, miles)} ${speedUnit(miles)}`;

export function formatDuration(ms) {
  const s = Math.floor(ms / 1000);
  const two = (n) => String(n).padStart(2, "0");
  const minutes = Math.floor(s / 60);
  return s >= 3600
    ? `${Math.floor(s / 3600)}:${two(minutes % 60)}:${two(s % 60)}`
    : `${minutes}:${two(s % 60)}`;
}

/** "Morning treadmill walk" etc., from the local hour the workout started. */
export function autoTitle(startMs, zoneOffsetSec) {
  const hour = new Date(startMs + zoneOffsetSec * 1000).getUTCHours();
  const part =
    hour >= 5 && hour <= 10 ? "Morning"
    : hour >= 11 && hour <= 16 ? "Afternoon"
    : hour >= 17 && hour <= 20 ? "Evening"
    : "Night";
  return `${part} treadmill walk`;
}
