// Strava OAuth and FIT upload, using the user's own Strava API application.

const API = "https://www.strava.com/api/v3";
const OAUTH = "https://www.strava.com/oauth";
const POLL_MS = 2_000;
const POLLS = 30;

export class StravaClient {
  constructor(settings, { pollMs = POLL_MS } = {}) {
    this.settings = settings;
    this.pollMs = pollMs;
  }

  get isConnected() {
    return this.settings.stravaRefreshToken !== "";
  }

  /** Opens Strava's approval page, then stores the tokens. Returns the athlete's name. */
  async connect(clientId, clientSecret) {
    await this.settings.save({ stravaClientId: clientId.trim(), stravaClientSecret: clientSecret.trim() });
    const state = crypto.randomUUID();
    const url = `${OAUTH}/authorize?` + new URLSearchParams({
      client_id: this.settings.stravaClientId,
      redirect_uri: chrome.identity.getRedirectURL(),
      response_type: "code",
      approval_prompt: "auto",
      scope: "activity:write,read",
      state,
    });
    const redirect = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
    const params = new URL(redirect).searchParams;
    if (params.has("error")) throw new Error(`authorization was cancelled (${params.get("error")})`);
    if (params.get("state") !== state) throw new Error("unexpected response from Strava");
    if (!params.has("code")) throw new Error("Strava did not return an authorization code");
    if (!(params.get("scope") ?? "").includes("activity:write")) {
      throw new Error('allow "Upload your activities" on the Strava page so workouts can be uploaded');
    }
    const json = await this.#postToken({ grant_type: "authorization_code", code: params.get("code") });
    const name = [json.athlete?.firstname, json.athlete?.lastname].filter(Boolean).join(" ") || "Strava athlete";
    await this.#saveTokens(json, { stravaAthlete: name });
    return name;
  }

  async disconnect() {
    const token = this.settings.stravaAccessToken;
    await this.settings.save({
      stravaAccessToken: "", stravaRefreshToken: "", stravaExpiresAt: 0, stravaAthlete: "",
    });
    if (!token) return;
    await fetch(`${OAUTH}/deauthorize`, { method: "POST", body: new URLSearchParams({ access_token: token }) })
      .catch(() => {}); // Offline: the tokens are forgotten here either way.
  }

  /** Uploads a FIT file and waits for Strava to process it. Returns the activity ID. */
  async upload(fit, { name, description, externalId }) {
    const headers = { Authorization: `Bearer ${await this.#accessToken()}` };
    const body = new FormData();
    body.set("data_type", "fit");
    body.set("name", name);
    body.set("description", description);
    body.set("trainer", "1");
    body.set("external_id", externalId);
    body.set("file", new Blob([fit], { type: "application/octet-stream" }), externalId);
    let json = await call(`${API}/uploads`, { method: "POST", headers, body });
    const uploadId = json.id_str ?? json.id;
    for (let i = 0; i < POLLS; i++) {
      const activityId = uploadResult(json);
      if (activityId) return activityId;
      await new Promise((r) => setTimeout(r, this.pollMs));
      json = await call(`${API}/uploads/${uploadId}`, { headers });
    }
    throw new Error("Strava is still processing the upload. Retry later.");
  }

  async #accessToken() {
    if (!this.isConnected) throw new Error("Strava not connected");
    if (Date.now() / 1000 >= this.settings.stravaExpiresAt - 120) {
      await this.#saveTokens(await this.#postToken({
        grant_type: "refresh_token", refresh_token: this.settings.stravaRefreshToken,
      }));
    }
    return this.settings.stravaAccessToken;
  }

  #postToken(params) {
    return call(`${OAUTH}/token`, {
      method: "POST",
      body: new URLSearchParams({
        client_id: this.settings.stravaClientId,
        client_secret: this.settings.stravaClientSecret,
        ...params,
      }),
    });
  }

  #saveTokens(json, extra = {}) {
    return this.settings.save({
      stravaAccessToken: json.access_token,
      stravaRefreshToken: json.refresh_token,
      stravaExpiresAt: json.expires_at,
      ...extra,
    });
  }
}

/** The activity ID once Strava has processed an upload, or null while it is still working. */
export function uploadResult(json) {
  if (json.activity_id) return json.activity_id;
  if (json.error) {
    // Re-uploads are rejected with "... duplicate of <a href='/activities/123'>...": that counts as done.
    const duplicate = /duplicate of.*?(\d{5,})/.exec(json.error);
    if (duplicate) return Number(duplicate[1]);
    throw new Error(`Strava: ${json.error}`);
  }
  return null;
}

async function call(url, options) {
  const resp = await fetch(url, { ...options, signal: AbortSignal.timeout(60_000) });
  const json = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(`Strava HTTP ${resp.status}${json?.message ? `: ${json.message}` : ""}`);
  if (!json) throw new Error("Strava sent an unreadable response");
  return json;
}
