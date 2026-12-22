// The Tread Sync tab: holds the treadmill connection, records workouts and shows the three views.

import { encodeFit } from "./lib/fit.js";
import {
  distanceUnit, distanceValue, formatDistance, formatDuration, speedInUnit, speedUnit, speedValue,
} from "./lib/format.js";
import { ACTIVE, IDLE, PAUSED, WorkoutRecorder, avgSpeedMps, elapsedMs } from "./lib/recorder.js";
import { inProgress, settings, workouts as store } from "./lib/storage.js";
import { StravaClient } from "./lib/strava.js";
import { NOT_CONNECTED, SyncManager, workoutTitle } from "./lib/sync.js";
import { CONNECTED, CONNECTING, DISCONNECTED, Treadmill, chooseTreadmill, rememberedTreadmill } from "./lib/treadmill.js";

const GIVE_UP_MS = 5 * 60_000;
const CHECKPOINT_EVERY_MS = 15_000;
const LOG_LINES = 400;

const $ = (id) => document.getElementById(id);
const show = (id, visible) => { $(id).hidden = !visible; };

/** Creates an element; children may be nodes or text. */
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...children);
  return e;
}

const tile = (label, value, unit = "") =>
  el("div", { class: "tile" }, el("span", { class: "hint" }, label), el("strong", {}, value), el("span", {}, unit));

let toastTimer;
function toast(message) {
  $("toast").textContent = message;
  show("toast", true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show("toast", false), 6_000);
}

// ---- State ----

const logLines = [];
let services = "";
let saved = []; // finished workouts, newest first

function log(line) {
  logLines.push(`${new Date().toLocaleTimeString("en-GB")} ${line}`);
  if (logLines.length > LOG_LINES) logLines.shift();
  if (view().name === "settings") renderDiagnostics();
}

const recorder = new WorkoutRecorder({
  autoStopMs: () => settings.autoStopMin * 60_000,
  strideM: () => settings.strideCm / 100,
});
const strava = new StravaClient(settings);
const sync = new SyncManager({ store, strava, settings, log, onChange: reloadWorkouts });
const treadmill = new Treadmill({
  state() {
    if (treadmill.state !== CONNECTED) recorder.onLinkLost(Date.now());
    renderLive();
  },
  data(reading) {
    // Background tabs get few timer ticks, so readings drive the recorder's clock too. Ticking
    // first also ends an old workout if this is the first reading after the computer slept.
    tick();
    recorder.onData(Date.now(), reading);
    renderLive();
  },
  log,
  services(text) {
    services = text;
  },
});

async function reloadWorkouts() {
  saved = await store.all();
  if (view().name !== "settings") render(); // Leaves half-typed settings alone.
}

// ---- Recording ----

let unreachableSinceMs = Date.now();
let lastCheckpointMs = 0;
let recording = false;

function tick() {
  const now = Date.now();
  const finished = recorder.tick(now);
  if (finished) saveAndSync(finished);

  if (treadmill.state !== CONNECTING) {
    unreachableSinceMs = now;
  } else if (!settings.keepReconnecting && recorder.phase === IDLE && now - unreachableSinceMs > GIVE_UP_MS) {
    log("Treadmill unreachable for 5 minutes; stopping");
    treadmill.disconnect();
  }

  const nowRecording = recorder.phase !== IDLE;
  if (nowRecording !== recording) {
    recording = nowRecording;
    showRecording(recording);
    if (!recording && !finished) inProgress.clear(); // otherwise cleared once the workout is saved
  }
  if (recording && now - lastCheckpointMs >= CHECKPOINT_EVERY_MS) {
    lastCheckpointMs = now;
    inProgress.save(recorder.state);
  }
}

/** Keeps the computer awake (the screen may turn off) and marks the toolbar icon while recording. */
function showRecording(on) {
  if (on) chrome.power.requestKeepAwake("system");
  else chrome.power.releaseKeepAwake();
  chrome.action.setBadgeBackgroundColor({ color: "#c73b00" });
  chrome.action.setBadgeText({ text: on ? "REC" : "" });
}

async function saveAndSync(w) {
  try {
    await store.save(w);
    if (recorder.phase === IDLE) await inProgress.clear();
    log(`Saved workout: ${formatDistance(w.distanceM, settings.useMiles)}`);
    await reloadWorkouts();
    await sync.sync(w.id);
  } catch (e) {
    log(`Could not save workout: ${e.message}`);
    toast(`Could not save workout: ${e.message}`);
  }
}

function finishWorkout() {
  const w = recorder.finish();
  if (w) saveAndSync(w);
  else toast("Workout too short to save (under 1 minute)");
  tick();
  renderLive();
}

// ---- Treadmill ----

async function connect(showAll = false) {
  // A device chosen earlier in this tab reconnects without asking again.
  if (treadmill.device && !showAll) {
    startConnecting(treadmill.device);
    return;
  }
  try {
    const device = await chooseTreadmill({ knownName: settings.deviceBluetoothName, showAll });
    if (!device) return;
    const bluetoothName = device.name ?? "";
    if (bluetoothName !== settings.deviceBluetoothName || !settings.deviceName) {
      await settings.save({ deviceBluetoothName: bluetoothName, deviceName: bluetoothName || "Treadmill" });
    }
    await settings.save({ deviceId: device.id });
    startConnecting(device);
  } catch (e) {
    log(`Bluetooth error: ${e.message}`);
    toast(`Bluetooth error: ${e.message}`);
  }
}

function startConnecting(device) {
  recorder.deviceName = settings.deviceName;
  unreachableSinceMs = Date.now();
  treadmill.connect(device);
}

function disconnect() {
  if (recorder.phase !== IDLE) finishWorkout();
  treadmill.disconnect();
}

let targetKmh = 0;
let targetSetMs = 0;

/** Rapid clicks build on the last requested speed rather than the belt's (lagging) reported speed. */
function changeSpeed(direction) {
  const stepKmh = settings.useMiles ? 0.1609344 : 0.1; // 0.1 in the displayed unit
  const now = Date.now();
  const base = now - targetSetMs < 3_000 ? targetKmh : recorder.snapshot().speedKmh;
  targetKmh = Math.min(Math.max(base + direction * stepKmh, 0.5), 12);
  targetSetMs = now;
  treadmill.setSpeedKmh(targetKmh);
}

const isBrave = "brave" in navigator;
const isLinux = navigator.userAgentData?.platform === "Linux";

/** The browser flags that turn on Web Bluetooth where it is off by default. Brave on Linux needs both. */
const bluetoothFlags = [
  isBrave && {
    name: "Web Bluetooth API",
    id: "brave-web-bluetooth-api",
    risk: "Low risk: sites can only reach a Bluetooth device after you pick it from a list.",
  },
  isLinux && {
    name: "Experimental Web Platform features",
    id: "enable-experimental-web-platform-features",
    risk: "Some risk: this also turns on unfinished, less tested browser features for every site you visit.",
  },
].filter(Boolean);

/** A step for one flag. Web links can't open the flags page, but an extension can open it in a tab. */
function flagStep({ name, id, risk }) {
  const button = el("button", { class: "quiet" }, `Open the ${name} flag`);
  button.addEventListener("click", () => chrome.tabs.create({ url: `chrome://flags/#${id}` }));
  return el("li", {}, "Set ", el("b", {}, name), " to ", el("b", {}, "Enabled"), ".",
    el("div", { class: "hint" }, risk), button);
}

/** How to keep the riskier Linux flag away from everyday browsing. Flags are shared by all profiles. */
function separateBrowserTip() {
  const command = `${isBrave ? "brave-browser" : "google-chrome"} --user-data-dir="$HOME/.config/tread-sync-browser"`;
  return el("details", {},
    el("summary", {}, "Safer: use a separate browser window just for Tread Sync"),
    el("p", {}, "Flags apply to all your profiles, but a copy of the browser with its own data folder has its own flags. " +
      "Start one with this command (the program name may differ on your system), then turn on the flags and load " +
      "Tread Sync there. Workouts and settings from this window don't carry over."),
    el("code", {}, command));
}

function bluetoothSetup() {
  const title = el("h2", {}, "Turn on Bluetooth for this browser");
  if (!bluetoothFlags.length) {
    return [title, el("p", {}, "This browser doesn't let extensions use Bluetooth. A work or school policy may be " +
      "blocking it, or the browser may not support it.")];
  }
  const browser = `${isBrave ? "Brave" : "This browser"}${isLinux ? " on Linux" : ""}`;
  return [
    title,
    el("p", {}, `${browser} keeps Bluetooth off until you allow it. You only need to do this once.`),
    el("ol", {},
      ...bluetoothFlags.map(flagStep),
      el("li", {}, "Click ", el("b", {}, "Relaunch"), " at the bottom of the flags page, then open Tread Sync again.")),
    ...(isLinux ? [separateBrowserTip()] : []),
  ];
}

async function checkBluetooth() {
  let problem = [];
  if (!navigator.bluetooth) {
    problem = bluetoothSetup();
  } else if (!(await navigator.bluetooth.getAvailability())) {
    problem = [el("p", {}, "Bluetooth is off or missing on this computer. Turn it on, then connect.")];
    if (isBrave) problem.push(el("p", {}, "If it is already on, Brave may be blocking it:"), el("ol", {}, ...bluetoothFlags.map(flagStep)));
  }
  $("bluetooth-problem").replaceChildren(...problem);
  show("bluetooth-problem", problem.length > 0);
  $("connect").disabled = $("show-all").disabled = !navigator.bluetooth;
}

// ---- Views ----

function view() {
  const [name, id] = location.hash.slice(1).split("/");
  if (name === "settings") return { name };
  const workout = name === "workout" && saved.find((w) => w.id === id);
  return workout ? { name, workout } : { name: "main" };
}

function render() {
  const v = view();
  for (const name of ["main", "workout", "settings"]) show(`view-${name}`, v.name === name);
  if (v.name === "main") {
    renderLive();
    $("workouts").replaceChildren(...(saved.length
      ? saved.map(workoutRow)
      : [el("p", { class: "hint" }, "No workouts yet. Start walking while connected and they appear here.")]));
  } else if (v.name === "workout") {
    renderWorkout(v.workout);
  } else {
    renderSettings();
  }
}

function liveStatus(phase) {
  if (treadmill.state === DISCONNECTED && phase === IDLE) return ["Not connected", ""];
  if (phase === ACTIVE) return ["Recording", "live"];
  if (phase === PAUSED) return [treadmill.state === CONNECTED ? "Paused" : "Paused: treadmill not connected", "wait"];
  if (treadmill.state === CONNECTING) return [`Connecting to ${settings.deviceName}`, "wait"];
  if (!treadmill.ftms) return ["Connected, but this treadmill uses an unknown protocol", "wait"];
  return ["Ready. Start walking to record", "good"];
}

/** Updates the live card in place, so buttons keep their focus and clicks. */
function renderLive() {
  if (view().name !== "main") return;
  const snap = recorder.snapshot();
  const miles = settings.useMiles;
  const [status, color] = liveStatus(snap.phase);
  if ($("status").textContent !== status) $("status").textContent = status;
  $("status-dot").className = color;
  $("timer").textContent = formatDuration(snap.activeMs);
  $("live-tiles").replaceChildren(
    tile("Distance", distanceValue(snap.distanceM, miles), distanceUnit(miles)),
    tile("Speed", speedValue(snap.speedKmh, miles), speedUnit(miles)),
    tile("Steps (est.)", snap.steps.toLocaleString()),
    tile("Calories", snap.kcal ?? "--", "kcal"),
  );
  const off = treadmill.state === DISCONNECTED;
  $("live-hint").textContent =
    snap.phase === PAUSED ? `Finishes automatically after ${settings.autoStopMin} min stopped.`
    : off ? "Close other treadmill apps first: the treadmill accepts only one connection. Keep this tab open while you walk."
    : treadmill.state === CONNECTED && !treadmill.ftms ? "Walk for a minute, then copy the diagnostics in Settings: they show what it sends."
    : "Keep this tab open while you walk. It can stay in the background.";
  $("connect").textContent = `Connect ${settings.deviceName || "treadmill"}`;
  show("connect", off);
  show("show-all", off);
  show("disconnect", !off);
  show("finish", snap.phase !== IDLE);

  show("controls", treadmill.state === CONNECTED && treadmill.ftms);
  $("belt-speed").textContent = speedValue(snap.speedKmh, miles);
  $("belt-unit").textContent = speedUnit(miles);
  $("belt").textContent = snap.speedKmh > 0 ? "Pause belt" : "Start belt";
}

function syncStatus(w) {
  if (w.stravaActivityId) return ["Uploaded", "good"];
  if (w.stravaError && w.stravaError !== NOT_CONNECTED) return ["Failed", "bad"];
  return ["Pending", "pending"];
}

function workoutRow(w) {
  const [text, color] = syncStatus(w);
  const facts = [formatDistance(w.distanceM, settings.useMiles), formatDuration(w.activeMs)];
  if (w.steps !== null) facts.push(`${w.steps.toLocaleString()} steps`);
  return el("a", { class: "card workout", href: `#workout/${w.id}` },
    el("div", {},
      el("strong", {}, new Date(w.startMs).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })),
      el("div", { class: "hint" }, facts.join("  ·  "))),
    el("span", { class: `sync ${color}` }, `Strava: ${text}`));
}

function renderWorkout(w) {
  const miles = settings.useMiles;
  $("workout-title").textContent = workoutTitle(w, settings);
  $("workout-date").textContent = new Date(w.startMs).toLocaleString([], { dateStyle: "full", timeStyle: "short" });
  $("workout-tiles").replaceChildren(
    tile("Distance", distanceValue(w.distanceM, miles), distanceUnit(miles)),
    tile("Moving time", formatDuration(w.activeMs)),
    tile("Avg speed", speedValue(avgSpeedMps(w) * 3.6, miles), speedUnit(miles)),
    tile("Max speed", speedValue(w.maxSpeedMps * 3.6, miles), speedUnit(miles)),
    tile("Steps (est.)", w.steps?.toLocaleString() ?? "--"),
    tile("Calories", w.kcal ?? "--", "kcal"),
  );
  $("workout-pauses").textContent = elapsedMs(w) - w.activeMs > 5_000
    ? `Elapsed ${formatDuration(elapsedMs(w))}, including ${w.pauses.length} pause${w.pauses.length === 1 ? "" : "s"}.`
    : "";
  $("chart").replaceChildren(...speedChart(w, miles));
  $("workout-sync").textContent = w.stravaActivityId ? "Uploaded" : w.stravaError ?? "Pending";
  show("retry", !w.stravaActivityId);
  show("open-strava", !!w.stravaActivityId);
  $("open-strava").href = `https://www.strava.com/activities/${w.stravaActivityId}`;
}

/** Speed over time; paused stretches are shaded. */
function speedChart(w, miles) {
  if (w.samples.length < 2) return [el("p", {}, "Not enough data for a chart.")];
  const W = 1000;
  const H = 160;
  const maxY = Math.max(speedInUnit(w.maxSpeedMps * 3.6, miles) * 1.15, 1);
  const x = (ms) => (((ms - w.startMs) / Math.max(elapsedMs(w), 1)) * W).toFixed(1);
  const y = (mps) => (H - (speedInUnit(mps * 3.6, miles) / maxY) * H).toFixed(1);
  const svg = (tag, attrs) => {
    const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };
  const chart = svg("svg", {
    viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", role: "img", "aria-label": "Speed over the workout",
  });
  for (const [from, to] of w.pauses) {
    chart.append(svg("rect", { class: "pause", x: x(from), y: 0, width: Math.max(x(to) - x(from), 1), height: H }));
  }
  for (const i of [1, 2, 3]) {
    chart.append(svg("line", { class: "grid", x1: 0, x2: W, y1: (H * i) / 4, y2: (H * i) / 4 }));
  }
  const points = w.samples.map(([tMs, , mps]) => `${x(tMs)},${y(mps)}`);
  chart.append(svg("path", { class: "speed", d: `M${points.join("L")}` }));
  return [
    el("p", { class: "hint" }, `Top of chart: ${maxY.toFixed(1)} ${speedUnit(miles)}`),
    chart,
    el("p", { class: "hint ends" }, el("span", {}, "0:00"), el("span", {}, formatDuration(elapsedMs(w)))),
  ];
}

function renderSettings() {
  const miles = settings.useMiles;
  document.querySelector(`[name=units][value=${miles ? "miles" : "km"}]`).checked = true;

  show("no-treadmill", !settings.deviceName);
  show("device-name-row", !!settings.deviceName);
  $("device-name").value = settings.deviceName;
  $("keep-reconnecting").checked = settings.keepReconnecting;

  show("strava-connected", strava.isConnected);
  show("strava-setup", !strava.isConnected);
  $("strava-athlete").textContent = `Connected as ${settings.stravaAthlete}. Workouts upload automatically.`;
  $("strava-title").value = settings.stravaTitle;
  $("callback-domain").textContent = new URL(chrome.identity.getRedirectURL()).hostname;
  $("strava-id").value = settings.stravaClientId;
  $("strava-secret").value = settings.stravaClientSecret;

  $("stride-label").textContent = `Step length (${miles ? "inches" : "cm"})`;
  $("stride").value = miles ? Math.round(settings.strideCm / 2.54) : settings.strideCm;
  $("stride").min = miles ? 12 : 30;
  $("stride").max = miles ? 59 : 150;
  $("stride-hint").textContent = "Used to estimate steps. Count steps for one minute at your usual speed, then length = " +
    (miles ? "mph × 1056 ÷ steps." : "km/h × 1667 ÷ steps.");
  $("auto-stop").value = settings.autoStopMin;
  renderDiagnostics();
}

const diagnostics = () =>
  `Services:\n${services || "Connect to the treadmill to list its Bluetooth services."}\n\nLog:\n${logLines.join("\n")}`;

function renderDiagnostics() {
  $("diagnostics").textContent = diagnostics();
}

// ---- Events ----

const onClick = (id, handler) => $(id).addEventListener("click", handler);

function wireMain() {
  onClick("connect", () => connect());
  onClick("show-all", () => connect(true));
  onClick("disconnect", disconnect);
  onClick("finish", finishWorkout);
  onClick("slower", () => changeSpeed(-1));
  onClick("faster", () => changeSpeed(1));
  onClick("belt", () => (recorder.snapshot().speedKmh > 0 ? treadmill.pauseBelt() : treadmill.startBelt()));
}

function wireWorkout() {
  onClick("retry", async () => {
    $("retry").disabled = true;
    await sync.sync(view().workout.id);
    $("retry").disabled = false;
  });
  onClick("download-fit", () => {
    const w = view().workout;
    const url = URL.createObjectURL(new Blob([encodeFit(w)], { type: "application/octet-stream" }));
    const day = new Date(w.startMs + w.zoneOffsetSec * 1000).toISOString().slice(0, 16).replace(":", "");
    el("a", { href: url, download: `tread-sync-${day}.fit` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
  onClick("delete", async () => {
    if (!confirm("Delete this workout? A copy already in Strava stays there.")) return;
    await store.delete(view().workout.id);
    location.hash = "";
    await reloadWorkouts();
  });
}

function wireSettings() {
  /** Saves a setting when its input changes; parse returns null for values to ignore. */
  const onChange = (input, key, parse) => input.addEventListener("change", async () => {
    const value = parse(input);
    if (value !== null) await settings.save({ [key]: value });
    renderSettings();
  });
  const intBetween = (lo, hi, value) => (Number.isInteger(value) && value >= lo && value <= hi ? value : null);

  for (const radio of document.getElementsByName("units")) onChange(radio, "useMiles", (i) => i.value === "miles");
  onChange($("device-name"), "deviceName", (i) => {
    const name = i.value.trim() || null;
    if (name) recorder.deviceName = name;
    return name;
  });
  onChange($("keep-reconnecting"), "keepReconnecting", (i) => i.checked);
  onChange($("strava-title"), "stravaTitle", (i) => i.value.trim());
  onChange($("stride"), "strideCm", (i) =>
    intBetween(30, 150, Math.round(i.valueAsNumber * (settings.useMiles ? 2.54 : 1))));
  onChange($("auto-stop"), "autoStopMin", (i) => intBetween(1, 30, i.valueAsNumber));

  const copy = async (text) => {
    await navigator.clipboard.writeText(text);
    toast("Copied");
  };
  onClick("copy-domain", () => copy($("callback-domain").textContent));
  onClick("copy-diagnostics", () => copy(diagnostics()));

  $("strava-setup").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("strava-connect").disabled = true;
    try {
      toast(`Connected to Strava as ${await strava.connect($("strava-id").value, $("strava-secret").value)}`);
      sync.syncPending();
    } catch (e) {
      log(`Strava connection failed: ${e.message}`);
      toast(`Strava connection failed: ${e.message}`);
    }
    $("strava-connect").disabled = false;
    render();
  });
  onClick("strava-disconnect", async () => {
    await strava.disconnect();
    render();
  });
}

// ---- Start ----

/** Resolves once this is the only Tread Sync tab, or to false if another one is open. */
function becomeOnlyTab() {
  return new Promise((resolve) => {
    // Waits briefly, because after a reload the previous page may still be letting go of the lock.
    navigator.locks.request("tread-sync", { signal: AbortSignal.timeout(1_500) }, () => {
      resolve(true);
      return new Promise(() => {}); // Hold the lock for as long as the tab lives.
    }).catch(() => resolve(false));
  });
}

async function start() {
  if (!(await becomeOnlyTab())) {
    show("blocked", true);
    return;
  }
  // Memory Saver must not unload the tab in the middle of a walk.
  const tab = await chrome.tabs.getCurrent();
  if (tab) chrome.tabs.update(tab.id, { autoDiscardable: false });

  await settings.load();
  wireMain();
  wireWorkout();
  wireSettings();

  showRecording(false); // Clears the badge if the last tab was closed while recording.
  const unfinished = await inProgress.load();
  recorder.deviceName = settings.deviceName;
  if (unfinished) {
    log("Continuing the workout from before the tab closed");
    recorder.restore(unfinished, Date.now());
  }

  window.addEventListener("hashchange", render);
  window.addEventListener("online", () => sync.syncPending());
  window.addEventListener("beforeunload", (event) => {
    if (recorder.phase !== IDLE) event.preventDefault(); // Asks before closing during a workout.
  });
  window.addEventListener("pagehide", () => {
    if (recorder.phase !== IDLE) inProgress.save(recorder.state);
    showRecording(false);
  });

  await reloadWorkouts();
  tick();
  setInterval(() => {
    tick();
    renderLive();
  }, 1_000);
  sync.syncPending();

  await checkBluetooth();
  navigator.bluetooth?.addEventListener("availabilitychanged", checkBluetooth);
  const known = await rememberedTreadmill(settings.deviceId);
  if (known && settings.keepReconnecting && treadmill.state === DISCONNECTED) startConnecting(known);
}

start();
