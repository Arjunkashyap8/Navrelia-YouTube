#!/usr/bin/env node
/**
 * One-time YouTube Analytics sign-in.
 *
 * Reads YT_CLIENT_ID / YT_CLIENT_SECRET from .env.local, opens Google's consent screen, and
 * saves the resulting refresh token as YT_REFRESH_TOKEN in .env.local. The token is never printed.
 *
 * Usage:  node scripts/youtube-oauth.mjs
 * OAuth client type "Desktop app" works as is. For a "Web application" client, add
 * http://127.0.0.1:53682/ as an authorised redirect URI first.
 * Scopes are read-only: youtube.readonly + yt-analytics.readonly.
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";

const ENV_PATH = resolve(process.cwd(), ".env.local");
const PORT = Number(process.env.YT_OAUTH_PORT || 53682);
const REDIRECT = `http://127.0.0.1:${PORT}/`;
const SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];

function readEnv() {
  if (!existsSync(ENV_PATH)) return {};
  const out = {};
  for (const line of readFileSync(ENV_PATH, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

function saveToken(token) {
  const text = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, "utf8") : "";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const line = `YT_REFRESH_TOKEN=${token}`;
  const next = /^YT_REFRESH_TOKEN=.*$/m.test(text)
    ? text.replace(/^YT_REFRESH_TOKEN=.*$/m, line)
    : `${text}${text && !text.endsWith(eol) ? eol : ""}${line}${eol}`;
  writeFileSync(ENV_PATH, next);
}

const env = readEnv();
const clientId = env.YT_CLIENT_ID;
const clientSecret = env.YT_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("Add YT_CLIENT_ID and YT_CLIENT_SECRET to .env.local first.");
  process.exit(1);
}

const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const state = randomBytes(16).toString("hex");
const authUrl =
  "https://accounts.google.com/o/oauth2/v2/auth?" +
  new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });

const page = (title, body) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:system-ui;max-width:520px;margin:80px auto;color:#0f172a"><h1 style="font-size:20px">${title}</h1><p>${body}</p></body>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", REDIRECT);
  if (url.pathname !== "/") return res.writeHead(404).end();
  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error");
  if (error || !code || url.searchParams.get("state") !== state) {
    res
      .writeHead(400, { "content-type": "text/html" })
      .end(page("Sign-in cancelled", "Close this tab and run the script again."));
    console.error(`Sign-in failed: ${error ?? "missing code or state mismatch"}`);
    server.close();
    process.exitCode = 1;
    return;
  }
  try {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: REDIRECT,
        grant_type: "authorization_code",
        code_verifier: verifier,
      }),
    });
    const json = await r.json();
    if (!r.ok || !json.refresh_token)
      throw new Error(json.error_description || json.error || "No refresh token returned");
    saveToken(json.refresh_token);
    res
      .writeHead(200, { "content-type": "text/html" })
      .end(
        page(
          "YouTube Analytics connected",
          "Saved to .env.local. Close this tab and restart the dashboard.",
        ),
      );
    console.log("Saved YT_REFRESH_TOKEN to .env.local. Restart the dashboard to load it.");
    console.log(
      "Tip: if your OAuth consent screen is in 'Testing', the token expires after 7 days. Publish the app to keep it working.",
    );
  } catch (e) {
    res
      .writeHead(500, { "content-type": "text/html" })
      .end(page("Couldn't finish sign-in", "See the terminal for details."));
    console.error(`Token exchange failed: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("Opening Google sign-in. Use the Google account that owns the YouTube channel.");
  console.log(`If the browser doesn't open, visit:\n${authUrl}\n`);
  const opener =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", authUrl]]
      : process.platform === "darwin"
        ? ["open", [authUrl]]
        : ["xdg-open", [authUrl]];
  try {
    spawn(opener[0], opener[1], { stdio: "ignore", detached: true }).unref();
  } catch {
    /* printed URL is the fallback */
  }
});
