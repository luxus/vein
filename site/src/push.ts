import { type AuthEnv, generateApiToken, generateId, verifyApiToken } from "./auth.ts";
import { consumeRateLimitBucket } from "./rate-limit.ts";
import { jsonResponse, sha256Hex } from "./worker.ts";

export interface PushEnv extends AuthEnv {
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
}

interface PushSubRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

function bytesToB64u(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64uToBytes(b64u: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64u.length % 4)) % 4);
  const raw = atob((b64u + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const keyMat = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    keyMat,
    length * 8,
  );
  return new Uint8Array(bits);
}

/** Encrypts a Web Push payload per RFC 8291 (`aes128gcm`) using native WebCrypto only. */
async function encryptWebPushPayload(
  payloadText: string,
  subP256dh: string,
  subAuth: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const enc = new TextEncoder();
  const uaPubRaw = b64uToBytes(subP256dh);
  const authSecret = b64uToBytes(subAuth);
  const uaPub = await crypto.subtle.importKey(
    "raw",
    uaPubRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const asKp = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const asPubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", asKp.publicKey));
  const sharedBits = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaPub }, asKp.privateKey, 256),
  );
  const keyInfo = concatBytes(enc.encode("WebPush: info\0"), uaPubRaw, asPubRaw);
  const ikm = await hkdf(authSecret, sharedBits, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const plaintext = concatBytes(enc.encode(payloadText), new Uint8Array([2]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, plaintext),
  );
  const header = new Uint8Array(16 + 4 + 1 + asPubRaw.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPubRaw.length;
  header.set(asPubRaw, 21);
  return concatBytes(header, ciphertext);
}

async function createVapidAuthHeader(
  endpoint: string,
  vapidPublicKey: string,
  vapidPrivateJwkJson: string,
): Promise<string> {
  const enc = new TextEncoder();
  const origin = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const hdr = bytesToB64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const pay = bytesToB64u(enc.encode(JSON.stringify({ aud: origin, exp, sub: "mailto:admin@vein.luxus.ai" })));
  const signingInput = `${hdr}.${pay}`;
  const jwk = JSON.parse(vapidPrivateJwkJson) as JsonWebKey;
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(signingInput)),
  );
  const jwt = `${signingInput}.${bytesToB64u(sig)}`;
  return `vapid t=${jwt}, k=${vapidPublicKey}`;
}

async function sendWebPushToUser(
  env: PushEnv,
  userId: string,
  title: string,
  body: string,
): Promise<void> {
  const pub = env.VAPID_PUBLIC_KEY?.trim() ?? "";
  const priv = env.VAPID_PRIVATE_KEY?.trim() ?? "";
  if (!env.DB || !pub || !priv) return;
  const res = await env.DB.prepare(
    "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?1 LIMIT 20",
  )
    .bind(userId)
    .all<PushSubRow>();
  if (!res.results.length) return;
  const payload = JSON.stringify({ title, body });
  await Promise.all(
    res.results.map(async (sub) => {
      try {
        const encrypted = await encryptWebPushPayload(payload, sub.p256dh, sub.auth);
        const authHdr = await createVapidAuthHeader(sub.endpoint, pub, priv);
        const pushRes = await fetch(sub.endpoint, {
          method: "POST",
          headers: {
            Authorization: authHdr,
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            TTL: "86400",
          },
          body: encrypted,
        });
        if (pushRes.status === 404 || pushRes.status === 410) {
          await env.DB?.prepare("DELETE FROM push_subscriptions WHERE id = ?1").bind(sub.id).run();
        }
      } catch {
        // Best-effort push delivery; never fail the API response.
      }
    }),
  );
}

interface SoldEventRow {
  id: number;
  league: string;
  tab_name: string;
  item_name: string;
  chaos_value: number;
  exalted_value: number;
  divine_value: number;
  detected_at: number;
}

interface IncomingSoldEvent {
  league?: unknown;
  tab_name?: unknown;
  item_name?: unknown;
  chaos_value?: unknown;
  exalted_value?: unknown;
  divine_value?: unknown;
  detected_at_unix?: unknown;
}

interface PinnedItemRow {
  id: string;
  item_name: string;
  base_type: string;
  price_label: string;
  trade_url: string;
  note: string;
  created_at: number;
}

interface PresenceRow {
  last_seen_at: number;
  label: string;
}

const DESKTOP_ONLINE_WINDOW_SEC = 180;

const MOBILE_MANIFEST_JSON = JSON.stringify(
  {
    name: "Vein Trade Alerts",
    short_name: "Vein",
    start_url: "/mobile/",
    scope: "/mobile/",
    display: "standalone",
    background_color: "#0d0e11",
    theme_color: "#b42336",
    icons: [
      { src: "/favicon.svg", sizes: "any", type: "image/svg+xml" },
    ],
  },
  null,
  2,
);

const MOBILE_SW_JS = `self.addEventListener('push', (event) => {
  let payload = { title: 'Vein — Item Sold', body: 'A listed item disappeared from your stash.' };
  try {
    if (event.data) payload = Object.assign(payload, event.data.json());
  } catch {}
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      data: { url: '/mobile/' },
      badge: '/favicon.svg',
      icon: '/favicon.svg',
    })
  );
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(clients.openWindow(event.notification.data?.url || '/mobile/'));
});`;

const MOBILE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="theme-color" content="#0d0e11">
<link id="pwa-manifest" rel="manifest" href="/mobile/manifest.webmanifest">
<title>Vein — Sold Alerts</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
    background: #0d0e11;
    color: #eceef2;
    margin: 0;
    padding: calc(env(safe-area-inset-top, 0px) + 18px) calc(env(safe-area-inset-right, 0px) + 16px) calc(env(safe-area-inset-bottom, 0px) + 40px) calc(env(safe-area-inset-left, 0px) + 16px);
    max-width: 560px;
    margin-inline: auto;
  }
  header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
  h1 { font-size: 20px; margin: 0; }
  .sub { font-size: 12px; color: #8c92a0; margin-top: 2px; }
  .card { background: #15171c; border: 1px solid #262933; border-radius: 12px; padding: 14px; margin-bottom: 12px; }
  .row { display: flex; gap: 8px; align-items: center; justify-content: space-between; }
  input { width: 100%; background: #0d0e11; color: #eceef2; border: 1px solid #2d313d; border-radius: 8px; padding: 9px 11px; font-size: 14px; }
  button { background: #b42336; color: #fff; border: 0; border-radius: 8px; padding: 9px 14px; font-size: 13px; font-weight: 600; cursor: pointer; white-space: nowrap; }
  button.sec { background: #262933; color: #eceef2; }
  .status { font-size: 12px; color: #9ca3af; margin-top: 8px; }
  .item { display: flex; justify-content: space-between; align-items: center; padding: 10px 0; border-bottom: 1px solid #22252f; gap: 10px; }
  .item:last-child { border-bottom: 0; }
  .name { font-size: 14px; font-weight: 600; }
  .meta { font-size: 12px; color: #8c92a0; margin-top: 2px; }
  .price { font-size: 13px; font-weight: 600; color: #4ade80; text-align: right; white-space: nowrap; }
  .presence { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: #9ca3af; margin-top: 4px; }
  .dot { width: 7px; height: 7px; border-radius: 99px; background: #525866; flex-shrink: 0; }
  .dot.on { background: #4ade80; box-shadow: 0 0 8px rgba(74, 222, 128, 0.65); }
  .pin-link { font-size: 12px; color: #fca5a5; text-decoration: none; font-weight: 600; }
  .pin-link:hover { text-decoration: underline; }
  .pin-actions { display: flex; gap: 8px; align-items: center; margin-top: 4px; }
  .footer-unpair { margin-top: 28px; text-align: center; }
  .unpair-link { background: transparent; border: 0; color: #6b7280; font-size: 12px; font-weight: 400; padding: 8px 12px; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
</style>
</head>
<body>
  <header>
    <div>
      <h1>Vein Alerts</h1>
      <div class="sub">Sold items &amp; couch-gaming picks</div>
      <div id="presence-pill" class="presence" style="display:none"><span id="presence-dot" class="dot"></span><span id="presence-text">Checking desktop…</span></div>
    </div>
    <button id="refresh-btn" class="sec" type="button">Refresh</button>
  </header>

  <div id="pair-card" class="card" style="display:none">
    <div style="font-size:13px;font-weight:600;margin-bottom:8px">Pair this device</div>
    <div class="row">
      <input id="tok-input" type="password" placeholder="vein_... token">
      <button id="save-tok-btn" type="button">Save</button>
    </div>
    <div class="status">Or scan the QR code from Vein Admin.</div>
  </div>

  <div id="push-card" class="card" style="display:none">
    <div class="row">
      <div>
        <div style="font-size:13px;font-weight:600">Push Notifications</div>
        <div id="push-status" class="status" style="margin-top:2px">Tap Enable to receive sold alerts.</div>
      </div>
      <button id="push-btn" type="button">Enable</button>
    </div>
  </div>

  <div id="pins-card" class="card" style="display:none">
    <div class="row" style="margin-bottom:6px">
      <strong style="font-size:14px">Sent from Vein</strong>
    </div>
    <div id="pins-feed"></div>
  </div>

  <div class="card">
    <div class="row" style="margin-bottom:6px">
      <strong style="font-size:14px">Recent Sales</strong>
    </div>
    <div id="feed"><div class="status">Loading…</div></div>
  </div>

  <div id="unpair-footer" class="footer-unpair" style="display:none">
    <button id="unpair-btn" class="unpair-link" type="button">Unpair this device</button>
  </div>

<script>
const KEY = 'vein_api_token';
function getToken() { return localStorage.getItem(KEY) || ''; }
async function absorbHashPairing() {
  const h = location.hash || '';
  const pm = h.match(/pair=([^&]+)/);
  if (pm && pm[1]) {
    const code = decodeURIComponent(pm[1]);
    history.replaceState(null, '', '/mobile/');
    try {
      const res = await fetch('/api/mobile/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (res.ok && data.token) {
        try { localStorage.setItem(KEY, data.token); } catch {}
      }
    } catch {}
    return;
  }
  const tm = h.match(/vein_token=([^&]+)/);
  if (tm && tm[1]) {
    const tok = decodeURIComponent(tm[1]);
    try { localStorage.setItem(KEY, tok); } catch {}
    history.replaceState(null, '', '/mobile/');
  }
}
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function fmtPrice(ev) {
  if (ev.divine_value >= 0.5) return ev.divine_value.toFixed(1) + ' div';
  if (ev.chaos_value >= 0.5) return ev.chaos_value.toFixed(1) + ' c';
  return ev.exalted_value.toFixed(0) + ' ex';
}
async function updatePushCardVisibility() {
  const card = document.getElementById('push-card');
  const tok = getToken();
  if (!tok) { card.style.display = 'none'; return; }
  if ('serviceWorker' in navigator && 'PushManager' in window) {
    try {
      const reg = await navigator.serviceWorker.getRegistration('/mobile/sw.js');
      const existing = reg ? await reg.pushManager.getSubscription() : null;
      if (existing) {
        card.style.display = 'none';
        return;
      }
    } catch {}
  }
  card.style.display = 'block';
}
function safeHttpUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '';
  } catch {
    return '';
  }
}
function fmtAgo(tsSec) {
  if (!tsSec) return 'never';
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - tsSec);
  if (diff < 60) return 'just now';
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  return Math.floor(diff / 86400) + 'd ago';
}
async function loadPresence(tok) {
  const pill = document.getElementById('presence-pill');
  const dot = document.getElementById('presence-dot');
  const txt = document.getElementById('presence-text');
  if (!tok) { pill.style.display = 'none'; return; }
  pill.style.display = 'inline-flex';
  try {
    const res = await fetch('/api/presence', { headers: { Authorization: 'Bearer ' + tok } });
    if (!res.ok) { dot.className = 'dot'; txt.textContent = 'Desktop status unavailable'; return; }
    const d = await res.json();
    if (d.online) {
      dot.className = 'dot on';
      txt.textContent = 'Desktop online' + (d.label ? ' · ' + d.label : '');
    } else {
      dot.className = 'dot';
      txt.textContent = 'Desktop offline · seen ' + fmtAgo(d.last_seen_at);
    }
  } catch {
    dot.className = 'dot';
    txt.textContent = 'Desktop status unavailable';
  }
}
async function loadPins(tok) {
  const card = document.getElementById('pins-card');
  const wrap = document.getElementById('pins-feed');
  if (!tok) { card.style.display = 'none'; return; }
  try {
    const res = await fetch('/api/pinned-items', { headers: { Authorization: 'Bearer ' + tok } });
    if (!res.ok) { card.style.display = 'none'; return; }
    const data = await res.json();
    const items = data.items || [];
    if (!items.length) { card.style.display = 'none'; return; }
    card.style.display = 'block';
    wrap.innerHTML = items.map(it => {
      const href = safeHttpUrl(it.trade_url);
      const link = href ? '<a class="pin-link" href="' + esc(href) + '" target="_blank" rel="noopener">Open Trade</a>' : '';
      return '<div class="item"><div><div class="name">' + esc(it.item_name) + '</div><div class="meta">' + esc(it.base_type || '') + (it.price_label ? ' · ' + esc(it.price_label) : '') + ' · ' + esc(fmtAgo(it.created_at)) + '</div><div class="pin-actions">' + link + '</div></div><button class="sec" data-dismiss="' + esc(it.id) + '" type="button" style="padding:5px 9px;font-size:11px">×</button></div>';
    }).join('');
    wrap.querySelectorAll('[data-dismiss]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-dismiss');
        await fetch('/api/pinned-items/' + encodeURIComponent(id), { method: 'DELETE', headers: { Authorization: 'Bearer ' + tok } });
        loadPins(tok);
      });
    });
  } catch {
    card.style.display = 'none';
  }
}
async function loadFeed() {
  const tok = getToken();
  document.getElementById('pair-card').style.display = tok ? 'none' : 'block';
  document.getElementById('unpair-footer').style.display = tok ? 'block' : 'none';
  await updatePushCardVisibility();
  loadPresence(tok);
  loadPins(tok);
  const feed = document.getElementById('feed');
  if (!tok) { feed.innerHTML = '<div class="status">Pair with your Vein API token to view sold items.</div>'; return; }
  const res = await fetch('/api/sold-events', { headers: { Authorization: 'Bearer ' + tok } });
  const data = await res.json();
  if (!res.ok) {
    feed.innerHTML = '<div class="status">' + esc(data.error || ('HTTP ' + res.status)) + '</div>';
    return;
  }
  if (!data.events || !data.events.length) {
    feed.innerHTML = '<div class="status">No sold items reported yet.</div>';
    return;
  }
  feed.innerHTML = data.events.map(ev =>
    '<div class="item"><div><div class="name">' + esc(ev.item_name) + '</div><div class="meta">Tab ' + esc(ev.tab_name) + ' · ' + esc(ev.league) + ' · ' + new Date(ev.detected_at * 1000).toLocaleString() + '</div></div><div class="price">' + esc(fmtPrice(ev)) + '</div></div>'
  ).join('');
}
function urlB64ToBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}
async function enablePush() {
  const st = document.getElementById('push-status');
  const tok = getToken();
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    st.textContent = 'Add to Home Screen on iOS 16.4+ to enable push.';
    return;
  }
  const keyRes = await fetch('/api/push/vapid-public-key');
  const keyData = await keyRes.json();
  if (!keyRes.ok || !keyData.publicKey) {
    st.textContent = 'VAPID push key not configured on server yet.';
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { st.textContent = 'Notification permission denied.'; return; }
  const reg = await navigator.serviceWorker.register('/mobile/sw.js');
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToBytes(keyData.publicKey) });
  const subJson = sub.toJSON();
  const saveRes = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
    body: JSON.stringify(subJson),
  });
  if (saveRes.ok) {
    document.getElementById('push-card').style.display = 'none';
  } else {
    st.textContent = 'Failed to save subscription.';
  }
}
document.getElementById('save-tok-btn').addEventListener('click', () => {
  const val = document.getElementById('tok-input').value.trim();
  if (!val) return;
  localStorage.setItem(KEY, val);
  loadFeed();
});
document.getElementById('unpair-btn').addEventListener('click', async () => {
  if (!confirm('Unpair this device? This revokes its device token on the server.')) return;
  const tok = getToken();
  if (tok) {
    try {
      await fetch('/api/mobile/unpair', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tok },
      });
    } catch {}
  }
  localStorage.removeItem(KEY);
  loadFeed();
});
document.getElementById('refresh-btn').addEventListener('click', loadFeed);
document.getElementById('push-btn').addEventListener('click', enablePush);
absorbHashPairing().finally(() => {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/mobile/sw.js').then(() => updatePushCardVisibility()).catch(() => {});
  }
  loadFeed();
});
</script>
</body>
</html>`;

export function handleMobilePage(): Response {
  return new Response(MOBILE_HTML, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function handleMobileManifest(): Response {
  return new Response(MOBILE_MANIFEST_JSON, {
    status: 200,
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}

interface PairCodeRow {
  user_id: string;
  label: string;
  limit_per_min: number;
  limit_per_day: number;
}

/** Exchanges a single-use short-lived pairing code for a dedicated revocable device API token. */
export async function handleMobileRedeem(request: Request, env: PushEnv): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, "no-store", 405);
  }
  if (!env.DB) {
    return jsonResponse({ ok: false, error: "db_not_configured" }, "no-store", 503);
  }
  const ip =
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown";
  const ipHash = await sha256Hex(`vein-pair-ip:${ip}`);
  const rl = await consumeRateLimitBucket(env.DB, `pair:ip:${ipHash}`, 300, 12);
  if (!rl.allowed) {
    return jsonResponse({ ok: false, error: "rate_limited", retryAfterSec: rl.retryAfterSec }, "no-store", 429);
  }
  let code = "";
  try {
    const body = (await request.json()) as { code?: unknown };
    if (typeof body?.code === "string") code = body.code.trim();
  } catch {
    return jsonResponse({ ok: false, error: "invalid_json" }, "no-store", 400);
  }
  if (!/^pair_[A-Za-z0-9_-]{16,128}$/.test(code)) {
    return jsonResponse({ ok: false, error: "invalid_pair_code" }, "no-store", 400);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const codeHash = await sha256Hex(code);
  const row = await env.DB.prepare(
    `UPDATE mobile_pair_codes
     SET consumed_at = ?1
     WHERE code_hash = ?2 AND consumed_at IS NULL AND expires_at > ?1
     RETURNING user_id, label, limit_per_min, limit_per_day`,
  )
    .bind(nowSec, codeHash)
    .first<PairCodeRow>();
  if (!row) {
    return jsonResponse({ ok: false, error: "pair_code_invalid_or_expired" }, "no-store", 401);
  }
  const id = generateId();
  const rawToken = generateApiToken();
  const tokenHash = await sha256Hex(rawToken);
  await env.DB.prepare(
    "INSERT INTO api_tokens (id, user_id, label, token_hash, limit_per_min, limit_per_day, revoked_at, last_used_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, NULL, ?7)",
  )
    .bind(id, row.user_id, row.label, tokenHash, row.limit_per_min, row.limit_per_day, nowSec)
    .run();
  return jsonResponse({ ok: true, token: rawToken, token_id: id, label: row.label }, "no-store", 200);
}

/** Revokes the calling device token and deletes its associated Web Push subscriptions. */
export async function handleMobileUnpair(
  request: Request,
  env: PushEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, "no-store", 405);
  }
  if (!env.DB) {
    return jsonResponse({ ok: false, error: "db_not_configured" }, "no-store", 503);
  }
  const caller = await verifyApiToken(request, env, ctx);
  if (!caller) {
    return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  await Promise.all([
    env.DB.prepare("UPDATE api_tokens SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL")
      .bind(nowSec, caller.tokenId)
      .run(),
    env.DB.prepare("DELETE FROM push_subscriptions WHERE token_id = ?1")
      .bind(caller.tokenId)
      .run(),
  ]);
  return jsonResponse({ ok: true }, "no-store", 200);
}

export function handleMobileSw(): Response {
  return new Response(MOBILE_SW_JS, {
    status: 200,
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function handleVapidPublicKey(env: PushEnv): Response {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim() ?? "";
  if (!publicKey) {
    return jsonResponse({ ok: false, error: "vapid_not_configured" }, "no-store", 503);
  }
  return jsonResponse({ ok: true, publicKey }, "public, max-age=3600", 200);
}

export async function handlePushSubscribe(
  request: Request,
  env: PushEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, "no-store", 405);
  }
  if (!env.DB) {
    return jsonResponse({ ok: false, error: "db_not_configured" }, "no-store", 503);
  }
  const caller = await verifyApiToken(request, env, ctx);
  if (!caller) {
    return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
  }
  let body: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ ok: false, error: "invalid_json" }, "no-store", 400);
  }
  const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
  const p256dh = typeof body.keys?.p256dh === "string" ? body.keys.p256dh.trim() : "";
  const auth = typeof body.keys?.auth === "string" ? body.keys.auth.trim() : "";
  if (!endpoint.startsWith("https://") || !p256dh || !auth) {
    return jsonResponse({ ok: false, error: "invalid_subscription" }, "no-store", 400);
  }
  const id = crypto.randomUUID();
  const nowSec = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (id, user_id, token_id, endpoint, p256dh, auth, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(endpoint) DO UPDATE SET
       user_id = excluded.user_id,
       token_id = excluded.token_id,
       p256dh = excluded.p256dh,
       auth = excluded.auth`,
  )
    .bind(id, caller.userId, caller.tokenId, endpoint, p256dh, auth, nowSec)
    .run();
  return jsonResponse({ ok: true, id }, "no-store", 201);
}

export async function handleSoldEvents(
  request: Request,
  env: PushEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!env.DB) {
    return jsonResponse({ ok: false, error: "db_not_configured" }, "no-store", 503);
  }
  const caller = await verifyApiToken(request, env, ctx);
  if (!caller) {
    return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
  }
  if (request.method === "GET") {
    const res = await env.DB.prepare(
      "SELECT id, league, tab_name, item_name, chaos_value, exalted_value, divine_value, detected_at FROM sold_events WHERE user_id = ?1 ORDER BY detected_at DESC, id DESC LIMIT 50",
    )
      .bind(caller.userId)
      .all<SoldEventRow>();
    return jsonResponse({ ok: true, events: res.results }, "no-store", 200);
  }
  if (request.method === "POST") {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "invalid_json" }, "no-store", 400);
    }
    const list: IncomingSoldEvent[] = Array.isArray(raw)
      ? (raw as IncomingSoldEvent[])
      : raw && typeof raw === "object" && Array.isArray((raw as { events?: unknown }).events)
        ? ((raw as { events: IncomingSoldEvent[] }).events)
        : [raw as IncomingSoldEvent];
    const nowSec = Math.floor(Date.now() / 1000);
    let inserted = 0;
    let firstTitle = "";
    let firstBody = "";
    for (const ev of list.slice(0, 50)) {
      const itemName = typeof ev.item_name === "string" ? ev.item_name.trim().slice(0, 120) : "";
      if (!itemName) continue;
      const league = typeof ev.league === "string" ? ev.league.trim().slice(0, 64) : "Standard";
      const tabName = typeof ev.tab_name === "string" ? ev.tab_name.trim().slice(0, 64) : "";
      const chaos = typeof ev.chaos_value === "number" && Number.isFinite(ev.chaos_value) ? Math.max(0, ev.chaos_value) : 0;
      const ex = typeof ev.exalted_value === "number" && Number.isFinite(ev.exalted_value) ? Math.max(0, ev.exalted_value) : 0;
      const div = typeof ev.divine_value === "number" && Number.isFinite(ev.divine_value) ? Math.max(0, ev.divine_value) : 0;
      const ts = typeof ev.detected_at_unix === "number" && Number.isFinite(ev.detected_at_unix) && ev.detected_at_unix > 0
        ? Math.floor(ev.detected_at_unix)
        : nowSec;
      await env.DB.prepare(
        "INSERT INTO sold_events (user_id, league, tab_name, item_name, chaos_value, exalted_value, divine_value, detected_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      )
        .bind(caller.userId, league, tabName, itemName, chaos, ex, div, ts)
        .run();
      if (!firstTitle) {
        const priceLabel = div >= 0.5 ? `${div.toFixed(1)} div` : chaos >= 0.5 ? `${chaos.toFixed(1)} c` : `${ex.toFixed(0)} ex`;
        firstTitle = `Vein — ${itemName}`;
        firstBody = `Tab ${tabName || "?"} · ${priceLabel} (${league})`;
      }
      inserted += 1;
    }
    if (inserted > 0 && firstTitle) {
      const title = inserted === 1 ? firstTitle : `Vein — ${inserted} items sold`;
      const body = inserted === 1 ? firstBody : `${firstBody} + ${inserted - 1} more`;
      ctx.waitUntil(sendWebPushToUser(env, caller.userId, title, body));
    }
    return jsonResponse({ ok: true, inserted }, "no-store", 201);
  }
  return jsonResponse({ ok: false, error: "method_not_allowed" }, "no-store", 405);
}

/** Handles `POST /api/presence/ping` and `GET /api/presence` for the desktop online indicator. */
export async function handlePresence(
  request: Request,
  env: PushEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!env.DB) {
    return jsonResponse({ ok: false, error: "db_not_configured" }, "no-store", 503);
  }
  const caller = await verifyApiToken(request, env, ctx);
  if (!caller) {
    return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (request.method === "POST") {
    let label = "";
    try {
      const body = (await request.json()) as { label?: unknown };
      if (typeof body?.label === "string") label = body.label.trim().slice(0, 48);
    } catch {
      // Optional body.
    }
    await env.DB.prepare(
      `INSERT INTO user_presence (user_id, last_seen_at, label)
       VALUES (?1, ?2, ?3)
       ON CONFLICT(user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at, label = excluded.label`,
    )
      .bind(caller.userId, nowSec, label)
      .run();
    return jsonResponse({ ok: true, online: true, last_seen_at: nowSec, label }, "no-store", 200);
  }
  if (request.method === "GET") {
    const row = await env.DB.prepare(
      "SELECT last_seen_at, label FROM user_presence WHERE user_id = ?1 LIMIT 1",
    )
      .bind(caller.userId)
      .first<PresenceRow>();
    const lastSeen = row?.last_seen_at ?? 0;
    const online = lastSeen > 0 && nowSec - lastSeen <= DESKTOP_ONLINE_WINDOW_SEC;
    return jsonResponse(
      { ok: true, online, last_seen_at: lastSeen, label: row?.label ?? "" },
      "no-store",
      200,
    );
  }
  return jsonResponse({ ok: false, error: "method_not_allowed" }, "no-store", 405);
}

/** Handles `GET /api/pinned-items`, `POST /api/pinned-items`, and `DELETE /api/pinned-items/:id`. */
export async function handlePinnedItems(
  request: Request,
  env: PushEnv,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response> {
  if (!env.DB) {
    return jsonResponse({ ok: false, error: "db_not_configured" }, "no-store", 503);
  }
  const caller = await verifyApiToken(request, env, ctx);
  if (!caller) {
    return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
  }
  if (url.pathname === "/api/pinned-items" && request.method === "GET") {
    const res = await env.DB.prepare(
      "SELECT id, item_name, base_type, price_label, trade_url, note, created_at FROM pinned_items WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 30",
    )
      .bind(caller.userId)
      .all<PinnedItemRow>();
    return jsonResponse({ ok: true, items: res.results }, "no-store", 200);
  }
  if (url.pathname === "/api/pinned-items" && request.method === "POST") {
    let body: {
      item_name?: unknown;
      base_type?: unknown;
      price_label?: unknown;
      trade_url?: unknown;
      note?: unknown;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ ok: false, error: "invalid_json" }, "no-store", 400);
    }
    const itemName = typeof body.item_name === "string" ? body.item_name.trim().slice(0, 120) : "";
    if (!itemName) {
      return jsonResponse({ ok: false, error: "missing_item_name" }, "no-store", 400);
    }
    const baseType = typeof body.base_type === "string" ? body.base_type.trim().slice(0, 120) : "";
    const priceLabel = typeof body.price_label === "string" ? body.price_label.trim().slice(0, 64) : "";
    const rawTradeUrl = typeof body.trade_url === "string" ? body.trade_url.trim().slice(0, 1024) : "";
    const tradeUrl = rawTradeUrl.startsWith("https://") || rawTradeUrl.startsWith("http://") ? rawTradeUrl : "";
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 240) : "";
    const id = crypto.randomUUID();
    const nowSec = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO pinned_items (id, user_id, item_name, base_type, price_label, trade_url, note, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
    )
      .bind(id, caller.userId, itemName, baseType, priceLabel, tradeUrl, note, nowSec)
      .run();
    const pushBody = [baseType, priceLabel].filter(Boolean).join(" · ") || "Opened from Vein overlay";
    ctx.waitUntil(sendWebPushToUser(env, caller.userId, `Vein — ${itemName}`, pushBody));
    return jsonResponse({ ok: true, id }, "no-store", 201);
  }
  if (url.pathname.startsWith("/api/pinned-items/") && request.method === "DELETE") {
    const id = decodeURIComponent(url.pathname.slice("/api/pinned-items/".length)).trim();
    if (!id || id.length > 64) {
      return jsonResponse({ ok: false, error: "invalid_id" }, "no-store", 400);
    }
    await env.DB.prepare("DELETE FROM pinned_items WHERE id = ?1 AND user_id = ?2")
      .bind(id, caller.userId)
      .run();
    return jsonResponse({ ok: true, id }, "no-store", 200);
  }
  return jsonResponse({ ok: false, error: "method_not_allowed" }, "no-store", 405);
}
