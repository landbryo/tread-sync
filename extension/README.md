# Tread Sync for Chrome

A browser extension that connects to a walking pad or treadmill over Bluetooth, records each walk automatically, and uploads it to Strava. It works in Chromium browsers (Chrome, Edge, Brave and others) on a computer with Bluetooth, and needs no phone.

## Install

1. Download [tread-sync-extension.zip](https://github.com/landbryo/tread-sync/releases/latest/download/tread-sync-extension.zip) and unzip it somewhere permanent, or use the `extension/` folder of a clone of this repository.
2. Open `chrome://extensions` (`edge://extensions` in Edge), turn on **Developer mode**, click **Load unpacked** and choose the folder.
3. Pin Tread Sync to the toolbar and click its icon.

To update, replace the folder's contents and click the reload arrow on the extensions page. Workouts and settings are kept. Removing the extension deletes them.

Some browsers have Web Bluetooth turned off by default. Tread Sync shows the steps for yours, with buttons that open the right settings:

- **Brave:** enable `brave://flags/#brave-web-bluetooth-api`.
- **Any browser on Linux:** enable `chrome://flags/#enable-experimental-web-platform-features`. This also turns on other experimental web features.
- **Brave on Linux:** enable both.

The Brave flag is low risk: sites can only reach a Bluetooth device after you pick it from a list. The Linux flag carries some risk, because it turns on unfinished, less tested features for every site. Flags apply to all profiles, so to keep it away from everyday browsing, run a copy of the browser with its own data folder and use it only for Tread Sync:

```bash
brave-browser --user-data-dir="$HOME/.config/tread-sync-browser"
```

## Use

1. Turn on the treadmill, close other treadmill apps (it accepts only one connection), click **Connect treadmill** and pick it. If it isn't listed, use **Choose from all devices**.
2. Walk. A workout starts when the belt moves, pauses when it stops, and finishes after the belt has been stopped for 2 minutes (configurable), or when you click **Finish and sync**.
3. Finished workouts are saved in the browser and uploaded to Strava as indoor walks. Failed uploads are retried when the tab opens or the computer comes back online, or with **Retry sync**. You can also download any workout as a FIT file.

Keep the Tread Sync tab open while you walk. It can be in the background. The computer is kept awake during a workout, though closing a laptop's lid still suspends it. If the tab closes by accident, reopen it and reconnect: the workout continues, or is saved if the auto-finish time has passed.

## Connect Strava

1. Create an application at https://www.strava.com/settings/api, or edit the one you made for the Android app.
2. Set **Authorization Callback Domain** to the domain shown in the extension's Settings. It is the same on every computer.
3. Paste the **Client ID** and **Client Secret** into Settings and click **Connect Strava**. Approve "Upload your activities".

The secret and tokens are stored unencrypted in the browser profile, so only connect Strava on computers you trust. Settings and workouts are not shared between computers.

## Differences from the Android app

- **No Health Connect**, which exists only on Android.
- **Reconnecting:** browsers don't let an extension wake up when a treadmill turns on. With **Stay ready** on, an open tab keeps trying to reconnect. After closing the tab or restarting the browser you usually need to click Connect and pick the treadmill again. If your browser remembers Bluetooth permissions, the tab reconnects by itself.
- **Unknown treadmills:** diagnostics can only list Bluetooth services named in advance in `lib/treadmill.js` (`DIAGNOSTIC_SERVICES`).

## Development

There is no build step and there are no dependencies. With Node 20 or newer, run the tests from this folder:

```bash
npm test
```

- `background.js`: opens or focuses the Tread Sync tab.
- `app.html`, `app.css`, `app.js`: the tab, which runs the recording and shows all screens.
- `lib/ftms.js`: decodes FTMS Treadmill Data packets.
- `lib/treadmill.js`: Bluetooth connection, reconnects, belt control, raw logging.
- `lib/recorder.js`: auto start, pause and finish, and distance that survives odometer resets.
- `lib/fit.js`: writes the FIT activity file.
- `lib/strava.js`, `lib/sync.js`: Strava sign-in, upload and retries.
- `lib/storage.js`: settings and workouts in `chrome.storage.local`.

The `key` in `manifest.json` is a public key that fixes the extension's ID, and with it the Strava callback domain. Remove it before a first upload to the Chrome Web Store, which assigns its own.
