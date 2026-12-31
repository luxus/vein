import { jsonResponse, sha256Hex } from "./worker.ts";

export interface AuthEnv {
  DB?: D1Database;
  ADMIN_TOKEN?: string;
  VEIN_API_TOKEN?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
}

export interface AdminAuthOptions {
  fetchImpl?: typeof fetch;
  nowSec?: number;
}

interface AccessJwk extends JsonWebKey {
  kid?: string;
  kty?: string;
}

interface CachedJwks {
  keys: AccessJwk[];
  fetchedAtMs: number;
}

const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;
const JWKS_MIN_REFETCH_MS = 10 * 1000;
const accessJwksCache = new Map<string, CachedJwks>();

export function clearAccessJwksCacheForTests(): void {
  accessJwksCache.clear();
}

function b64uToUint8(b64u: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64u.length % 4)) % 4);
  const raw = atob((b64u + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function normalizeTeamDomain(raw: string): string | null {
  let d = raw.trim().toLowerCase();
  if (!d) return null;
  if (d.startsWith("https://")) {
    d = d.slice("https://".length);
  }
  while (d.endsWith("/")) {
    d = d.slice(0, -1);
  }
  if (!d.includes(".")) {
    d = `${d}.cloudflareaccess.com`;
  }
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.cloudflareaccess\.com$/.test(d)) {
    return null;
  }
  return d;
}

function parseJsonObject(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function fetchAccessJwks(
  domain: string,
  fetchImpl: typeof fetch,
  forceRefresh: boolean,
): Promise<AccessJwk[] | null> {
  const nowMs = Date.now();
  const cached = accessJwksCache.get(domain);
  if (cached) {
    if (!forceRefresh && nowMs - cached.fetchedAtMs < JWKS_CACHE_TTL_MS) {
      return cached.keys;
    }
    if (forceRefresh && nowMs - cached.fetchedAtMs < JWKS_MIN_REFETCH_MS) {
      return cached.keys;
    }
  }
  try {
    const res = await fetchImpl(`https://${domain}/cdn-cgi/access/certs`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      return cached?.keys ?? null;
    }
    const body: unknown = await res.json();
    const keys =
      body && typeof body === "object" && Array.isArray((body as { keys?: unknown }).keys)
        ? ((body as { keys: AccessJwk[] }).keys)
        : null;
    if (!keys) return cached?.keys ?? null;
    accessJwksCache.set(domain, { keys, fetchedAtMs: nowMs });
    return keys;
  } catch {
    return cached?.keys ?? null;
  }
}

function audMatches(payloadAud: unknown, allowedAuds: string[]): boolean {
  if (typeof payloadAud === "string") {
    return allowedAuds.includes(payloadAud);
  }
  if (Array.isArray(payloadAud)) {
    return payloadAud.some((v) => typeof v === "string" && allowedAuds.includes(v));
  }
  return false;
}

async function verifyCloudflareAccessJwt(
  jwt: string,
  env: AuthEnv,
  options?: AdminAuthOptions,
): Promise<boolean> {
  const domain = normalizeTeamDomain(env.CF_ACCESS_TEAM_DOMAIN ?? "");
  const allowedAuds = (env.CF_ACCESS_AUD ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (!domain || allowedAuds.length === 0) {
    return false;
  }
  const parts = jwt.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return false;
  }
  let headerBytes: Uint8Array<ArrayBuffer>;
  let payloadBytes: Uint8Array<ArrayBuffer>;
  let sigBytes: Uint8Array<ArrayBuffer>;
  try {
    headerBytes = b64uToUint8(parts[0]);
    payloadBytes = b64uToUint8(parts[1]);
    sigBytes = b64uToUint8(parts[2]);
  } catch {
    return false;
  }
  const header = parseJsonObject(headerBytes);
  const payload = parseJsonObject(payloadBytes);
  if (!header || !payload) return false;
  if (header.alg !== "RS256") return false;
  const kid = typeof header.kid === "string" ? header.kid.trim() : "";
  if (!kid) return false;

  const expectedIss = `https://${domain}`;
  if (payload.iss !== expectedIss) return false;

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSec) {
    return false;
  }
  if (typeof payload.nbf === "number" && (!Number.isFinite(payload.nbf) || payload.nbf > nowSec + 60)) {
    return false;
  }
  if (!audMatches(payload.aud, allowedAuds)) {
    return false;
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  let keys = await fetchAccessJwks(domain, fetchImpl, false);
  let jwk = keys?.find((k) => k.kid === kid && k.kty === "RSA") ?? null;
  if (!jwk) {
    keys = await fetchAccessJwks(domain, fetchImpl, true);
    jwk = keys?.find((k) => k.kid === kid && k.kty === "RSA") ?? null;
  }
  if (!jwk) return false;

  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sigBytes, data);
  } catch {
    return false;
  }
}

export interface AuthorizedCaller {
  userId: string;
  tokenId: string;
  limitPerMin: number;
  limitPerDay: number;
}

interface TokenDbRow {
  id: string;
  user_id: string;
  label: string;
  limit_per_min: number;
  limit_per_day: number;
  revoked_at: number | null;
  last_used_at: number | null;
  created_at: number;
}

interface QuotaRow {
  count: number;
  reset_at: number;
}

const DEFAULT_LIMIT_PER_MIN = 6;
const DEFAULT_LIMIT_PER_DAY = 150;
const MAX_LIMIT_PER_MIN = 120;
const MAX_LIMIT_PER_DAY = 5000;

export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function extractCallerToken(request: Request): string {
  const auth = request.headers.get("Authorization")?.trim() ?? "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return request.headers.get("X-Vein-Token")?.trim() ?? "";
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function generateApiToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `vein_${toBase64Url(bytes)}`;
}

function generateId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

function generatePairCode(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return `pair_${toBase64Url(bytes)}`;
}

const PAIR_CODE_TTL_SEC = 600;

export { clampInt, generateApiToken, generateId, isValidIdentifier };

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function isValidIdentifier(raw: string): boolean {
  return /^[A-Za-z0-9._#@-]{1,64}$/.test(raw);
}

/**
 * Checks whether an incoming request is authorized for `/api/admin/*`.
 * Accepts either a constant-time `ADMIN_TOKEN` bearer token or a cryptographically
 * verified Cloudflare Access `Cf-Access-Jwt-Assertion` JWT (RS256, `iss`, `aud`, `exp`).
 * Never trusts header presence alone; fails closed.
 */
export async function isAdminAuthorized(
  request: Request,
  env: AuthEnv,
  options?: AdminAuthOptions,
): Promise<boolean> {
  const adminToken = env.ADMIN_TOKEN?.trim() ?? "";
  if (adminToken) {
    const candidate = extractCallerToken(request);
    if (candidate && constantTimeEqual(candidate, adminToken)) {
      return true;
    }
  }
  const cfJwt = request.headers.get("Cf-Access-Jwt-Assertion")?.trim() ?? "";
  if (!cfJwt) {
    return false;
  }
  return verifyCloudflareAccessJwt(cfJwt, env, options);
}

/**
 * Verifies a caller's API token against D1 (`api_tokens`, SHA-256 hashed).
 * Multiple tokens belonging to the same `user_id` (e.g. `linux`, `windows`) are allowed
 * and revoked individually by token `id`.
 */
export async function verifyApiToken(
  request: Request,
  env: AuthEnv,
  ctx: ExecutionContext,
): Promise<AuthorizedCaller | null> {
  const candidate = extractCallerToken(request);
  if (!candidate) return null;

  if (env.DB) {
    const tokenHash = await sha256Hex(candidate);
    const row = await env.DB.prepare(
      "SELECT id, user_id, label, limit_per_min, limit_per_day, revoked_at, last_used_at, created_at FROM api_tokens WHERE token_hash = ?1 LIMIT 1",
    )
      .bind(tokenHash)
      .first<TokenDbRow>();
    if (!row || row.revoked_at !== null) {
      return null;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    ctx.waitUntil(
      env.DB.prepare("UPDATE api_tokens SET last_used_at = ?1 WHERE id = ?2")
        .bind(nowSec, row.id)
        .run()
        .catch(() => undefined),
    );
    return {
      userId: row.user_id,
      tokenId: row.id,
      limitPerMin: Math.max(1, row.limit_per_min),
      limitPerDay: Math.max(1, row.limit_per_day),
    };
  }

  const fallbackToken = env.VEIN_API_TOKEN?.trim() ?? "";
  if (fallbackToken && constantTimeEqual(candidate, fallbackToken)) {
    return {
      userId: "legacy",
      tokenId: "legacy",
      limitPerMin: DEFAULT_LIMIT_PER_MIN,
      limitPerDay: DEFAULT_LIMIT_PER_DAY,
    };
  }
  return null;
}

async function incrementBucket(
  db: D1Database,
  bucketKey: string,
  windowSec: number,
  nowSec: number,
): Promise<QuotaRow> {
  const resetAt = Math.floor(nowSec / windowSec) * windowSec + windowSec;
  const row = await db
    .prepare(
      `INSERT INTO api_usage_windows (bucket_key, count, reset_at)
       VALUES (?1, 1, ?2)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = CASE WHEN reset_at <= ?3 THEN 1 ELSE count + 1 END,
         reset_at = CASE WHEN reset_at <= ?3 THEN ?2 ELSE reset_at END
       RETURNING count, reset_at`,
    )
    .bind(bucketKey, resetAt, nowSec)
    .first<QuotaRow>();
  return row ?? { count: 1, reset_at: resetAt };
}

/**
 * Globally enforces per-`user_id` minute and day quotas in D1 so all tokens
 * belonging to the same user share one quota across every Cloudflare PoP.
 */
export async function consumeUserQuota(
  db: D1Database,
  caller: AuthorizedCaller,
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const minKey = `min:${caller.userId}`;
  const dayKey = `day:${caller.userId}`;
  const [minRow, dayRow] = await Promise.all([
    incrementBucket(db, minKey, 60, nowSec),
    incrementBucket(db, dayKey, 86400, nowSec),
  ]);
  if (minRow.count > caller.limitPerMin) {
    return { allowed: false, retryAfterSec: Math.max(1, minRow.reset_at - nowSec) };
  }
  if (dayRow.count > caller.limitPerDay) {
    return { allowed: false, retryAfterSec: Math.max(1, dayRow.reset_at - nowSec) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

/**
 * Handles `/api/admin/tokens` (GET list, POST create) and `/api/admin/tokens/:id` (DELETE revoke).
 */
export async function handleAdminTokens(
  request: Request,
  env: AuthEnv,
  url: URL,
  options?: AdminAuthOptions,
): Promise<Response> {
  if (!(await isAdminAuthorized(request, env, options))) {
    return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
  }
  if (!env.DB) {
    return jsonResponse({ ok: false, error: "db_not_configured" }, "no-store", 503);
  }

  const path = url.pathname;
  if (path === "/api/admin/tokens" && request.method === "GET") {
    const userFilter = url.searchParams.get("user_id")?.trim() ?? "";
    const stmt = userFilter
      ? env.DB.prepare(
          "SELECT id, user_id, label, limit_per_min, limit_per_day, revoked_at, last_used_at, created_at FROM api_tokens WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 200",
        ).bind(userFilter)
      : env.DB.prepare(
          "SELECT id, user_id, label, limit_per_min, limit_per_day, revoked_at, last_used_at, created_at FROM api_tokens ORDER BY created_at DESC LIMIT 200",
        );
    const res = await stmt.all<TokenDbRow>();
    return jsonResponse({ ok: true, tokens: res.results }, "no-store", 200);
  }

  if (path === "/api/admin/tokens" && request.method === "POST") {
    let parsed: Record<string, unknown>;
    try {
      const raw: unknown = await request.json();
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return jsonResponse({ ok: false, error: "invalid_json" }, "no-store", 400);
      }
      parsed = raw as Record<string, unknown>;
    } catch {
      return jsonResponse({ ok: false, error: "invalid_json" }, "no-store", 400);
    }
    const userId = typeof parsed.user_id === "string" ? parsed.user_id.trim() : "";
    if (!isValidIdentifier(userId)) {
      return jsonResponse({ ok: false, error: "invalid_user_id" }, "no-store", 400);
    }
    const label = typeof parsed.label === "string" ? parsed.label.trim().slice(0, 64) : "";
    const limitPerMin = clampInt(parsed.limit_per_min, DEFAULT_LIMIT_PER_MIN, 1, MAX_LIMIT_PER_MIN);
    const limitPerDay = clampInt(parsed.limit_per_day, DEFAULT_LIMIT_PER_DAY, 1, MAX_LIMIT_PER_DAY);

    const id = generateId();
    const rawToken = generateApiToken();
    const tokenHash = await sha256Hex(rawToken);
    const nowSec = Math.floor(Date.now() / 1000);

    await env.DB.prepare(
      "INSERT INTO api_tokens (id, user_id, label, token_hash, limit_per_min, limit_per_day, revoked_at, last_used_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, NULL, ?7)",
    )
      .bind(id, userId, label, tokenHash, limitPerMin, limitPerDay, nowSec)
      .run();

    return jsonResponse(
      {
        ok: true,
        id,
        user_id: userId,
        label,
        token: rawToken,
        limit_per_min: limitPerMin,
        limit_per_day: limitPerDay,
        created_at: nowSec,
      },
      "no-store",
      201,
    );
  }

  if (path.startsWith("/api/admin/tokens/") && request.method === "DELETE") {
    const id = decodeURIComponent(path.slice("/api/admin/tokens/".length)).trim();
    if (!id || id.length > 64) {
      return jsonResponse({ ok: false, error: "invalid_token_id" }, "no-store", 400);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const res = await env.DB.prepare(
      "UPDATE api_tokens SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL",
    )
      .bind(nowSec, id)
      .run();
    const changed = res.meta.changes ?? 0;
    if (changed === 0) {
      return jsonResponse({ ok: false, error: "not_found_or_already_revoked" }, "no-store", 404);
    }
    return jsonResponse({ ok: true, id, revoked_at: nowSec }, "no-store", 200);
  }

  return jsonResponse({ ok: false, error: "method_not_allowed" }, "no-store", 405);
}

const ADMIN_UI_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Vein Admin — API Tokens</title>
<style>
  :root { color-scheme: dark; }
  body { font-family: ui-sans-serif, system-ui, sans-serif; background: #0d0e11; color: #eceef2; max-width: 860px; margin: 32px auto; padding: 0 16px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .sub { color: #8c92a0; font-size: 13px; margin: 0 0 20px; }
  .card { background: #15171c; border: 1px solid #262933; border-radius: 10px; padding: 16px; margin-bottom: 16px; }
  .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #a5abba; }
  input { background: #0d0e11; color: #eceef2; border: 1px solid #2d313d; border-radius: 6px; padding: 7px 10px; font-size: 13px; }
  button { background: #b42336; color: #fff; border: 0; border-radius: 6px; padding: 8px 14px; font-size: 13px; cursor: pointer; font-weight: 600; }
  button.sec { background: #262933; color: #eceef2; }
  button:hover { opacity: 0.9; }
  .secret { display: none; margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: #102418; border: 1px solid #245c39; font-family: ui-monospace, monospace; font-size: 13px; word-break: break-all; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid #22252f; }
  th { color: #8c92a0; font-weight: 500; font-size: 12px; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 99px; font-size: 11px; font-weight: 600; }
  .ok { background: #143322; color: #4ade80; }
  .rev { background: #331419; color: #f87171; }
  .err { color: #f87171; font-size: 13px; margin-top: 8px; }
</style>
</head>
<body>
  <h1>Vein Admin — API Tokens</h1>
  <p class="sub">Protected by Cloudflare Access · Multiple tokens per user share one global quota.</p>
  <div class="card">
    <form id="create-form" class="row">
      <label>User ID<input id="user_id" required placeholder="iAmHot#7218"></label>
      <label>Label<input id="label" placeholder="linux"></label>
      <label>Limit / min<input id="lmin" type="number" value="6" min="1" max="120" style="width:90px"></label>
      <label>Limit / day<input id="lday" type="number" value="150" min="1" max="5000" style="width:95px"></label>
      <button type="submit">Create Token</button>
    </form>
    <div id="secret-box" class="secret">
      <div style="color:#86efac;font-size:12px;margin-bottom:6px">Copy now — shown only once:</div>
      <div id="secret-val"></div>
      <div class="row" style="margin-top:8px">
        <button id="copy-btn" class="sec" type="button">Copy Token</button>
        <button id="qr-btn" class="sec" type="button">Pair Mobile (One-Time QR)</button>
      </div>
      <div id="qr-wrap" style="display:none;margin-top:12px;padding:12px;background:#fff;border-radius:8px;width:fit-content;color:#111;text-align:center">
        <div id="qr-svg"></div>
        <div style="font-size:11px;margin-top:6px;font-family:ui-sans-serif,system-ui,sans-serif">One-time 10 min code · Scan → Safari → Add to Home Screen</div>
      </div>
    </div>
    <div id="err" class="err"></div>
  </div>
  <div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:10px">
      <strong>Issued Tokens</strong>
      <button id="refresh-btn" class="sec" type="button">Refresh</button>
    </div>
    <table>
      <thead><tr><th>User</th><th>Label</th><th>Quota</th><th>Status</th><th>Last used</th><th></th></tr></thead>
      <tbody id="rows"><tr><td colspan="6" style="color:#8c92a0">Loading…</td></tr></tbody>
    </table>
  </div>
<script>
const fmtTs = (s) => s ? new Date(s * 1000).toLocaleString() : '—';
async function load() {
  const err = document.getElementById('err');
  err.textContent = '';
  const res = await fetch('/api/admin/tokens', { credentials: 'same-origin' });
  const data = await res.json();
  const tbody = document.getElementById('rows');
  if (!res.ok) { err.textContent = data.error || 'Failed to load tokens'; tbody.innerHTML = ''; return; }
  if (!data.tokens.length) { tbody.innerHTML = '<tr><td colspan="6" style="color:#8c92a0">No tokens yet.</td></tr>'; return; }
  tbody.innerHTML = data.tokens.map(t => {
    const pill = t.revoked_at ? '<span class="pill rev">Revoked</span>' : '<span class="pill ok">Active</span>';
    const btn = t.revoked_at ? '' : '<button class="sec" data-revoke="' + t.id + '">Revoke</button>';
    return '<tr><td>' + esc(t.user_id) + '</td><td>' + esc(t.label || '—') + '</td><td>' + t.limit_per_min + '/m · ' + t.limit_per_day + '/d</td><td>' + pill + '</td><td>' + fmtTs(t.last_used_at) + '</td><td>' + btn + '</td></tr>';
  }).join('');
  tbody.querySelectorAll('[data-revoke]').forEach(el => {
    el.addEventListener('click', async () => {
      const id = el.getAttribute('data-revoke');
      if (!confirm('Revoke this token?')) return;
      await fetch('/api/admin/tokens/' + encodeURIComponent(id), { method: 'DELETE', credentials: 'same-origin' });
      load();
    });
  });
}
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
document.getElementById('create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('err');
  err.textContent = '';
  const body = {
    user_id: document.getElementById('user_id').value.trim(),
    label: document.getElementById('label').value.trim(),
    limit_per_min: Number(document.getElementById('lmin').value),
    limit_per_day: Number(document.getElementById('lday').value),
  };
  const res = await fetch('/api/admin/tokens', { method: 'POST', credentials: 'same-origin', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) { err.textContent = data.error || 'Create failed'; return; }
  document.getElementById('secret-val').textContent = data.token;
  document.getElementById('secret-box').style.display = 'block';
  document.getElementById('label').value = '';
  load();
});
document.getElementById('copy-btn').addEventListener('click', () => {
  navigator.clipboard.writeText(document.getElementById('secret-val').textContent);
});
// Minimal local QR generator (Byte mode, EC level L, versions 1-6) so tokens never leave the browser.
const QR_CAP_L = [0,17,32,53,78,106,134];
const QR_DATA_L = [0,19,34,55,80,108,136];
const QR_EC_L = [0,7,10,15,20,26,18];
const QR_BLOCKS_L = [0,1,1,1,1,1,2];
const QR_ALIGN = [[],[],[6,18],[6,22],[6,26],[6,30],[6,34]];
const GF_EXP = new Uint8Array(512), GF_LOG = new Uint8Array(256);
(() => { let x = 1; for (let i = 0; i < 255; i++) { GF_EXP[i] = x; GF_LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; } for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]; })();
const gfMul = (a, b) => (a && b) ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0;
function rsGen(deg) {
  let g = [1];
  for (let i = 0; i < deg; i++) {
    const ng = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) { ng[j] ^= g[j]; ng[j + 1] ^= gfMul(g[j], GF_EXP[i]); }
    g = ng;
  }
  return g;
}
function rsEc(data, ecLen) {
  const g = rsGen(ecLen), buf = new Uint8Array(data.length + ecLen);
  buf.set(data);
  for (let i = 0; i < data.length; i++) {
    const c = buf[i];
    if (c) for (let j = 0; j < g.length; j++) buf[i + j] ^= gfMul(g[j], c);
  }
  return buf.slice(data.length);
}
function qrSvg(text) {
  const bytes = new TextEncoder().encode(text);
  let v = 1;
  while (v <= 6 && bytes.length > QR_CAP_L[v]) v++;
  if (v > 6) return '<div style="font-size:12px">URL too long for QR</div>';
  const bits = [];
  const push = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  push(4, 4); push(bytes.length, 8);
  for (const b of bytes) push(b, 8);
  const totalDataBits = QR_DATA_L[v] * 8;
  for (let i = 0; i < 4 && bits.length < totalDataBits; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const dc = [];
  for (let i = 0; i < bits.length; i += 8) { let w = 0; for (let j = 0; j < 8; j++) w = (w << 1) | bits[i + j]; dc.push(w); }
  const pads = [0xec, 0x11];
  for (let p = 0; dc.length < QR_DATA_L[v]; p++) dc.push(pads[p & 1]);
  const nb = QR_BLOCKS_L[v], bsz = Math.floor(dc.length / nb), ecLen = QR_EC_L[v];
  const dBlocks = [], eBlocks = [];
  for (let b = 0; b < nb; b++) { const sl = dc.slice(b * bsz, (b + 1) * bsz); dBlocks.push(sl); eBlocks.push(rsEc(sl, ecLen)); }
  const cw = [];
  for (let i = 0; i < bsz; i++) for (let b = 0; b < nb; b++) cw.push(dBlocks[b][i]);
  for (let i = 0; i < ecLen; i++) for (let b = 0; b < nb; b++) cw.push(eBlocks[b][i]);
  const sz = 17 + 4 * v;
  const mod = Array.from({ length: sz }, () => new Int8Array(sz).fill(-1));
  const res = Array.from({ length: sz }, () => new Uint8Array(sz));
  const setF = (r, c, val) => { if (r >= 0 && r < sz && c >= 0 && c < sz) { mod[r][c] = val; res[r][c] = 1; } };
  const finder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const dark = r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
      setF(r0 + r, c0 + c, dark ? 1 : 0);
    }
  };
  finder(0, 0); finder(0, sz - 7); finder(sz - 7, 0);
  const ap = QR_ALIGN[v];
  for (const ar of ap) for (const ac of ap) {
    if (res[ar][ac]) continue;
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) {
      const dark = Math.max(Math.abs(r), Math.abs(c)) === 2 || (r === 0 && c === 0);
      setF(ar + r, ac + c, dark ? 1 : 0);
    }
  }
  for (let i = 8; i < sz - 8; i++) { setF(6, i, (i & 1) ? 0 : 1); setF(i, 6, (i & 1) ? 0 : 1); }
  setF(sz - 8, 8, 1);
  for (let i = 0; i < 9; i++) { if (!res[8][i]) res[8][i] = 1; if (!res[i][8]) res[i][8] = 1; }
  for (let i = 0; i < 8; i++) { res[8][sz - 1 - i] = 1; res[sz - 1 - i][8] = 1; }
  const dbits = [];
  for (const b of cw) for (let i = 7; i >= 0; i--) dbits.push((b >> i) & 1);
  let di = 0, up = true;
  for (let c = sz - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    for (let step = 0; step < sz; step++) {
      const r = up ? sz - 1 - step : step;
      for (let dc2 = 0; dc2 < 2; dc2++) {
        const cc = c - dc2;
        if (res[r][cc]) continue;
        const bit = di < dbits.length ? dbits[di++] : 0;
        mod[r][cc] = bit ^ (((r + cc) % 2 === 0) ? 1 : 0);
      }
    }
    up = !up;
  }
  // Format info for EC level L (01) + mask 0 (000) -> 0x77c4 (BCH masked)
  const fmt = 0x77c4;
  const fbit = (i) => (fmt >> i) & 1;
  const f1 = [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];
  for (let i = 0; i < 15; i++) mod[f1[i][0]][f1[i][1]] = fbit(14 - i);
  for (let i = 0; i < 7; i++) mod[sz - 1 - i][8] = fbit(i);
  for (let i = 7; i < 15; i++) mod[8][sz - 15 + i] = fbit(i);
  const scale = 5, pad = 2, dim = (sz + pad * 2) * scale;
  let paths = '';
  for (let r = 0; r < sz; r++) for (let c = 0; c < sz; c++) if (mod[r][c] === 1) paths += 'M' + ((c + pad) * scale) + ' ' + ((r + pad) * scale) + 'h' + scale + 'v' + scale + 'h-' + scale + 'z';
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + dim + '" height="' + dim + '" viewBox="0 0 ' + dim + ' ' + dim + '"><rect width="100%" height="100%" fill="#fff"/><path d="' + paths + '" fill="#000"/></svg>';
}
document.getElementById('qr-btn').addEventListener('click', async () => {
  const wrap = document.getElementById('qr-wrap');
  const err = document.getElementById('err');
  const showing = wrap.style.display === 'block';
  if (showing) { wrap.style.display = 'none'; document.getElementById('qr-btn').textContent = 'Pair Mobile (One-Time QR)'; return; }
  err.textContent = '';
  const body = {
    user_id: document.getElementById('user_id').value.trim(),
    label: document.getElementById('label').value.trim() || 'mobile',
    limit_per_min: Number(document.getElementById('lmin').value),
    limit_per_day: Number(document.getElementById('lday').value),
  };
  const res = await fetch('/api/admin/pair-code', { method: 'POST', credentials: 'same-origin', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok || !data.code) { err.textContent = data.error || 'Failed to create pairing code'; return; }
  const url = location.origin + '/mobile/#pair=' + encodeURIComponent(data.code);
  document.getElementById('qr-svg').innerHTML = qrSvg(url);
  wrap.style.display = 'block';
  document.getElementById('qr-btn').textContent = 'Hide QR Code';
});
document.getElementById('refresh-btn').addEventListener('click', load);
load();
</script>
</body>
</html>`;

/**
 * Handles `POST /api/admin/pair-code` — mints a 10-minute single-use pairing code
 * for mobile PWA QR onboarding so long-lived `vein_...` tokens are never placed in URLs or QR codes.
 */
export async function handleAdminPairCode(
  request: Request,
  env: AuthEnv,
  options?: AdminAuthOptions,
): Promise<Response> {
  if (!(await isAdminAuthorized(request, env, options))) {
    return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
  }
  if (!env.DB) {
    return jsonResponse({ ok: false, error: "db_not_configured" }, "no-store", 503);
  }
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, "no-store", 405);
  }
  let parsed: Record<string, unknown>;
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return jsonResponse({ ok: false, error: "invalid_json" }, "no-store", 400);
    }
    parsed = raw as Record<string, unknown>;
  } catch {
    return jsonResponse({ ok: false, error: "invalid_json" }, "no-store", 400);
  }
  const userId = typeof parsed.user_id === "string" ? parsed.user_id.trim() : "";
  if (!isValidIdentifier(userId)) {
    return jsonResponse({ ok: false, error: "invalid_user_id" }, "no-store", 400);
  }
  const label = typeof parsed.label === "string" && parsed.label.trim()
    ? parsed.label.trim().slice(0, 64)
    : "mobile";
  const limitPerMin = clampInt(parsed.limit_per_min, DEFAULT_LIMIT_PER_MIN, 1, MAX_LIMIT_PER_MIN);
  const limitPerDay = clampInt(parsed.limit_per_day, DEFAULT_LIMIT_PER_DAY, 1, MAX_LIMIT_PER_DAY);
  const code = generatePairCode();
  const codeHash = await sha256Hex(code);
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAt = nowSec + PAIR_CODE_TTL_SEC;

  await env.DB.prepare(
    "INSERT INTO mobile_pair_codes (code_hash, user_id, label, limit_per_min, limit_per_day, expires_at, consumed_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)",
  )
    .bind(codeHash, userId, label, limitPerMin, limitPerDay, expiresAt)
    .run();

  return jsonResponse({ ok: true, code, expires_at: expiresAt, user_id: userId, label }, "no-store", 201);
}

/** Serves the minimal token management UI behind Cloudflare Access at `/api/admin/`. */
export async function handleAdminUi(
  request: Request,
  env: AuthEnv,
  options?: AdminAuthOptions,
): Promise<Response> {
  if (!(await isAdminAuthorized(request, env, options))) {
    return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
  }
  return new Response(ADMIN_UI_HTML, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
