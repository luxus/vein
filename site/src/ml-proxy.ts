import {
  constantTimeEqual,
  consumeUserQuota,
  verifyApiToken,
} from "./auth.ts";
import { consumeRateLimitBucket } from "./rate-limit.ts";
import {
  getWorkerCache,
  isAllowedReportOrigin,
  jsonResponse,
  looksLikePoe2Item,
  sha256Hex,
} from "./worker.ts";

export interface MlEnv {
  STASHSAGE_API_KEY?: string;
  VEIN_API_TOKEN?: string;
  DB?: D1Database;
  ADMIN_TOKEN?: string;
}

const STASHSAGE_BASE_URL = "https://stashsage-serve.fly.dev";
const MAX_ML_REQUEST_BYTES = 12 * 1024;
const LEAGUES_CACHE_TTL_SEC = 900;
const PREDICT_CACHE_TTL_SEC = 600;
const NO_MODEL_CACHE_TTL_SEC = 1800;
const RATE_WINDOW_SEC = 60;
const PER_IP_RATE_MAX = 6;
const GLOBAL_RATE_MAX = 26;
const DEFAULT_RETRY_AFTER_SEC = 15;
const MAX_RETRY_AFTER_SEC = 300;
const USER_AGENT = "vein-site/0.9.8";

const LEAGUES_CACHE_KEY = "https://vein-ml-cache.internal/leagues/v1";
const COOLDOWN_CACHE_KEY = "https://vein-ml-cache.internal/cooldown/v1";
const GLOBAL_RATE_CACHE_KEY = "https://vein-ml-cache.internal/rate/global/v1";

interface RateWindowState {
  count: number;
  resetAt: number;
}

interface CooldownState {
  untilMs: number;
}

interface PredictRequestBody {
  item_text?: unknown;
  league?: unknown;
  source?: unknown;
}

interface NormalizedLeague {
  id: string;
  label: string;
}

interface NormalizedNeighbor {
  item_name: string;
  price_exalts: number | null;
  price_simple: string;
}

function isAuthorizedLegacyCaller(request: Request, env: MlEnv, url: URL): boolean {
  const configuredToken = env.VEIN_API_TOKEN?.trim() ?? "";
  const origin = request.headers.get("Origin")?.trim() ?? "";
  if (origin) {
    return isAllowedReportOrigin(request, url);
  }
  if (!configuredToken) {
    return true;
  }
  const auth = request.headers.get("Authorization")?.trim() ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const headerToken = request.headers.get("X-Vein-Token")?.trim() ?? "";
  const candidate = bearer || headerToken;
  if (!candidate) return false;
  return constantTimeEqual(candidate, configuredToken);
}

function isAllowedMlOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get("Origin")?.trim() ?? "";
  if (!origin) return true;
  return isAllowedReportOrigin(request, url);
}

function jsonWithRetryAfter(body: unknown, retryAfterSec: number): Response {
  const secs = Math.max(1, Math.min(MAX_RETRY_AFTER_SEC, Math.ceil(retryAfterSec)));
  return new Response(JSON.stringify(body), {
    status: 429,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Retry-After": String(secs),
    },
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function clampRetryAfter(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.max(1, Math.min(MAX_RETRY_AFTER_SEC, Math.ceil(raw)));
  }
  if (typeof raw === "string") {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(1, Math.min(MAX_RETRY_AFTER_SEC, parsed));
    }
  }
  return DEFAULT_RETRY_AFTER_SEC;
}

function extractRetryAfter(res: Response, bodyObj: Record<string, unknown> | null): number {
  const headerVal = res.headers.get("Retry-After");
  if (headerVal) {
    const parsed = Number.parseInt(headerVal.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(1, Math.min(MAX_RETRY_AFTER_SEC, parsed));
    }
  }
  const errObj = asRecord(bodyObj?.error);
  const details = asRecord(errObj?.details);
  return clampRetryAfter(details?.retry_after_seconds);
}

async function readRateWindow(cache: Cache, key: Request, now: number): Promise<RateWindowState> {
  const cached = await cache.match(key);
  if (cached) {
    try {
      const parsed = asRecord(await cached.json());
      const count = asFiniteNumber(parsed?.count);
      const resetAt = asFiniteNumber(parsed?.resetAt);
      if (count !== null && resetAt !== null && now < resetAt) {
        return { count, resetAt };
      }
    } catch {
      // Ignore malformed cache state.
    }
  }
  return { count: 0, resetAt: now + RATE_WINDOW_SEC * 1000 };
}

function writeCacheJson(cache: Cache, key: Request, body: unknown, maxAgeSec: number, status = 200): Promise<void> {
  const ttl = Math.max(1, Math.ceil(maxAgeSec));
  return cache.put(
    key,
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${ttl}`,
      },
    }),
  );
}

function normalizePredictResponse(raw: Record<string, unknown>, cached: boolean): Record<string, unknown> | null {
  const xgb = asRecord(raw.xgb);
  const preds = asRecord(xgb?.predictions);
  const predictedExalts = asFiniteNumber(preds?.xgb);
  if (predictedExalts === null) return null;

  const league = asRecord(raw.league);
  const conv = asRecord(raw.currency_conversions);
  const release = asRecord(raw.release);
  const knn = asRecord(raw.knn);
  const knnSummary = asRecord(knn?.summary);
  const rawNeighbors = Array.isArray(knn?.neighbors) ? knn.neighbors : [];

  const neighbors: NormalizedNeighbor[] = [];
  for (let i = 0; i < rawNeighbors.length && neighbors.length < 3; i++) {
    const n = asRecord(rawNeighbors[i]);
    if (!n) continue;
    neighbors.push({
      item_name: asString(n.item_name),
      price_exalts: asFiniteNumber(n.price_exalts),
      price_simple: asString(n.price_simple),
    });
  }

  const rawFreshness = release?.training_data_as_of;
  const fallbackScrape = conv?.scrape_captured_at;
  const fallbackTrained = release?.model_trained_at;
  const fallbackBuild = release?.build_date;
  const trainingDataAsOf =
    typeof rawFreshness === "string" && rawFreshness.trim().length > 0
      ? rawFreshness
      : typeof fallbackScrape === "string" && fallbackScrape.trim().length > 0
        ? fallbackScrape
        : typeof fallbackTrained === "string" && fallbackTrained.trim().length > 0
          ? fallbackTrained
          : typeof fallbackBuild === "string" && fallbackBuild.trim().length > 0
            ? fallbackBuild
            : null;

  return {
    ok: true,
    cached,
    provider: "stashsage",
    request_id: asString(raw.request_id),
    league_id: asString(league?.id),
    league_label: asString(league?.label),
    league_defaulted: league?.defaulted === true,
    predicted_exalts: predictedExalts,
    bucket: asString(xgb?.bucket),
    bucket_low_exalts: asFiniteNumber(xgb?.bucket_low),
    bucket_high_exalts: asFiniteNumber(xgb?.bucket_high),
    divine_to_exalt: asFiniteNumber(conv?.divine_to_exalt) ?? 0,
    chaos_to_exalt: asFiniteNumber(conv?.chaos_to_exalt) ?? 0,
    knn_count: Math.max(0, Math.floor(asFiniteNumber(knnSummary?.count) ?? 0)),
    knn_median_exalts: asFiniteNumber(knnSummary?.median),
    knn_mean_exalts: asFiniteNumber(knnSummary?.mean),
    knn_note: asString(knnSummary?.note),
    knn_agrees: typeof knnSummary?.agrees_with_prediction === "boolean" ? knnSummary.agrees_with_prediction : null,
    training_data_as_of: trainingDataAsOf,
    model_version: asString(release?.model_version),
    neighbors,
  };
}

export function handleMlStatus(env: MlEnv): Response {
  return jsonResponse(
    {
      ok: true,
      configured: Boolean(env.STASHSAGE_API_KEY?.trim()),
      provider: "stashsage",
    },
    "no-store",
  );
}

export async function handleMlLeagues(
  request: Request,
  env: MlEnv,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response> {
  if (request.method !== "GET") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, "no-store", 405);
  }
  if (!isAllowedMlOrigin(request, url)) {
    return jsonResponse({ ok: false, error: "invalid_origin" }, "no-store", 403);
  }
  const originHeader = request.headers.get("Origin")?.trim() ?? "";
  if (env.DB && !originHeader) {
    const caller = await verifyApiToken(request, env, ctx);
    if (!caller) {
      return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
    }
    const quota = await consumeUserQuota(env.DB, caller);
    if (!quota.allowed) {
      return jsonWithRetryAfter(
        { ok: false, error: "rate_limited", retry_after_secs: quota.retryAfterSec },
        quota.retryAfterSec,
      );
    }
  } else if (!isAuthorizedLegacyCaller(request, env, url)) {
    return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
  }
  const apiKey = env.STASHSAGE_API_KEY?.trim();
  if (!apiKey) {
    return jsonResponse({ ok: false, error: "not_configured" }, "no-store", 503);
  }

  const cache = getWorkerCache();
  const cacheKey = new Request(LEAGUES_CACHE_KEY);
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      return jsonResponse(await hit.json(), "public, max-age=300", 200);
    }
  }

  let res: Response;
  try {
    res = await fetch(`${STASHSAGE_BASE_URL}/leagues`, {
      method: "GET",
      headers: {
        "X-API-Key": apiKey,
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    console.error(JSON.stringify({ event: "ml_leagues_network_error", error: err instanceof Error ? err.message : String(err) }));
    return jsonResponse({ ok: false, error: "upstream_failed" }, "no-store", 502);
  }

  if (res.status === 401 || res.status === 403) {
    console.error(JSON.stringify({ event: "ml_leagues_auth_failed", status: res.status }));
    return jsonResponse({ ok: false, error: "upstream_auth_failed" }, "no-store", 503);
  }
  if (!res.ok) {
    console.error(JSON.stringify({ event: "ml_leagues_failed", status: res.status }));
    return jsonResponse({ ok: false, error: "upstream_failed" }, "no-store", 502);
  }

  let raw: Record<string, unknown> | null;
  try {
    raw = asRecord(await res.json());
  } catch {
    return jsonResponse({ ok: false, error: "upstream_failed" }, "no-store", 502);
  }
  if (!raw) {
    return jsonResponse({ ok: false, error: "upstream_failed" }, "no-store", 502);
  }

  const rawLeagues = Array.isArray(raw.leagues) ? raw.leagues : [];
  const leagues: NormalizedLeague[] = [];
  for (const item of rawLeagues) {
    const rec = asRecord(item);
    const id = asString(rec?.id).trim();
    if (!id) continue;
    leagues.push({ id, label: asString(rec?.label, id) });
  }
  const release = asRecord(raw.release);
  const payload = {
    ok: true,
    provider: "stashsage",
    default_league: asString(raw.default_league),
    leagues,
    release_version: asString(release?.model_version || release?.api_version),
  };

  if (cache) {
    ctx.waitUntil(writeCacheJson(cache, cacheKey, payload, LEAGUES_CACHE_TTL_SEC));
  }
  return jsonResponse(payload, "public, max-age=300", 200);
}

export async function handleMlPredict(
  request: Request,
  env: MlEnv,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, "no-store", 405);
  }
  if (!isAllowedMlOrigin(request, url)) {
    return jsonResponse({ ok: false, error: "invalid_origin" }, "no-store", 403);
  }
  const originHeader = request.headers.get("Origin")?.trim() ?? "";
  if (env.DB && !originHeader) {
    const caller = await verifyApiToken(request, env, ctx);
    if (!caller) {
      return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
    }
    const quota = await consumeUserQuota(env.DB, caller);
    if (!quota.allowed) {
      return jsonWithRetryAfter(
        { ok: false, error: "rate_limited", retry_after_secs: quota.retryAfterSec },
        quota.retryAfterSec,
      );
    }
  } else if (!isAuthorizedLegacyCaller(request, env, url)) {
    return jsonResponse({ ok: false, error: "unauthorized" }, "no-store", 401);
  }
  const contentType = request.headers.get("Content-Type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return jsonResponse({ ok: false, error: "unsupported_media_type" }, "no-store", 415);
  }

  const contentLength = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_ML_REQUEST_BYTES) {
    return jsonResponse({ ok: false, error: "payload_too_large" }, "no-store", 413);
  }

  const apiKey = env.STASHSAGE_API_KEY?.trim();
  if (!apiKey) {
    return jsonResponse({ ok: false, error: "not_configured" }, "no-store", 503);
  }

  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).byteLength > MAX_ML_REQUEST_BYTES) {
    return jsonResponse({ ok: false, error: "payload_too_large" }, "no-store", 413);
  }

  let body: PredictRequestBody;
  try {
    const parsed: unknown = JSON.parse(rawBody);
    const rec = asRecord(parsed);
    if (!rec) {
      return jsonResponse({ ok: false, error: "invalid_json" }, "no-store", 400);
    }
    body = rec;
  } catch {
    return jsonResponse({ ok: false, error: "invalid_json" }, "no-store", 400);
  }

  const rawItemText = typeof body.item_text === "string" ? body.item_text : "";
  const itemTextNorm = rawItemText.replace(/\r\n/g, "\n").trim();
  if (itemTextNorm.length < 20 || itemTextNorm.length > 8192 || !looksLikePoe2Item(itemTextNorm)) {
    return jsonResponse({ ok: false, error: "invalid_item_text" }, "no-store", 400);
  }

  const rawLeague = typeof body.league === "string" ? body.league.trim() : "";
  if (rawLeague.length > 64 || (rawLeague.length > 0 && !/^[A-Za-z0-9 _'-]{1,64}$/.test(rawLeague))) {
    return jsonResponse({ ok: false, error: "invalid_league" }, "no-store", 400);
  }

  const source =
    body.source === "vein-desktop" || body.source === "vein-web" ? body.source : "vein";

  const cache = getWorkerCache();
  const predictHash = await sha256Hex(`${rawLeague.toLowerCase()}\n${itemTextNorm}`);
  const predictKey = new Request(`https://vein-ml-cache.internal/predict/v1/${predictHash}`);
  if (cache) {
    const hit = await cache.match(predictKey);
    if (hit) {
      const hitStatus = hit.status === 404 || hit.status === 422 ? hit.status : 200;
      return jsonResponse(await hit.json(), "no-store", hitStatus);
    }
  }

  const now = Date.now();
  const cooldownKey = new Request(COOLDOWN_CACHE_KEY);
  const globalRateKey = new Request(GLOBAL_RATE_CACHE_KEY);
  let ipRateKey: Request | null = null;
  let nextIpState: RateWindowState | null = null;
  let nextGlobalState: RateWindowState | null = null;

  const ip =
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown";
  const ipHash = await sha256Hex(`vein-ml-ip:${ip}`);

  if (cache) {
    const cooldownRes = await cache.match(cooldownKey);
    if (cooldownRes) {
      try {
        const cd = asRecord(await cooldownRes.json()) as Partial<CooldownState> | null;
        const untilMs = asFiniteNumber(cd?.untilMs);
        if (untilMs !== null && now < untilMs) {
          const retryAfterSecs = Math.max(1, Math.ceil((untilMs - now) / 1000));
          return jsonWithRetryAfter({ ok: false, error: "rate_limited", retry_after_secs: retryAfterSecs }, retryAfterSecs);
        }
      } catch {
        // Ignore malformed cooldown cache entry.
      }
    }
  }

  if (env.DB) {
    const [ipRate, globalRate] = await Promise.all([
      consumeRateLimitBucket(env.DB, `ml:ip:${ipHash}`, RATE_WINDOW_SEC, PER_IP_RATE_MAX),
      consumeRateLimitBucket(env.DB, "ml:global", RATE_WINDOW_SEC, GLOBAL_RATE_MAX),
    ]);
    if (!ipRate.allowed) {
      return jsonWithRetryAfter(
        { ok: false, error: "rate_limited", retry_after_secs: ipRate.retryAfterSec },
        ipRate.retryAfterSec,
      );
    }
    if (!globalRate.allowed) {
      return jsonWithRetryAfter(
        { ok: false, error: "rate_limited", retry_after_secs: globalRate.retryAfterSec },
        globalRate.retryAfterSec,
      );
    }
  } else if (cache) {
    ipRateKey = new Request(`https://vein-ml-cache.internal/rate/ip/${ipHash}`);

    const [ipState, globalState] = await Promise.all([
      readRateWindow(cache, ipRateKey, now),
      readRateWindow(cache, globalRateKey, now),
    ]);
    if (ipState.count >= PER_IP_RATE_MAX) {
      const retryAfterSecs = Math.max(1, Math.ceil((ipState.resetAt - now) / 1000));
      return jsonWithRetryAfter({ ok: false, error: "rate_limited", retry_after_secs: retryAfterSecs }, retryAfterSecs);
    }
    if (globalState.count >= GLOBAL_RATE_MAX) {
      const retryAfterSecs = Math.max(1, Math.ceil((globalState.resetAt - now) / 1000));
      return jsonWithRetryAfter({ ok: false, error: "rate_limited", retry_after_secs: retryAfterSecs }, retryAfterSecs);
    }
    nextIpState = { count: ipState.count + 1, resetAt: ipState.resetAt };
    nextGlobalState = { count: globalState.count + 1, resetAt: globalState.resetAt };
  }

  const upstreamBody: Record<string, string> = {
    item_text: itemTextNorm,
    source,
  };
  if (rawLeague.length > 0) {
    upstreamBody.league = rawLeague;
  }

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(`${STASHSAGE_BASE_URL}/predict`, {
      method: "POST",
      headers: {
        "X-API-Key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
      body: JSON.stringify(upstreamBody),
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    console.error(JSON.stringify({ event: "ml_predict_network_error", error: err instanceof Error ? err.message : String(err) }));
    return jsonResponse({ ok: false, error: "upstream_failed" }, "no-store", 502);
  }

  if (cache && ipRateKey && nextIpState && nextGlobalState) {
    const ipTtl = Math.max(1, Math.ceil((nextIpState.resetAt - Date.now()) / 1000));
    const globalTtl = Math.max(1, Math.ceil((nextGlobalState.resetAt - Date.now()) / 1000));
    ctx.waitUntil(
      Promise.all([
        writeCacheJson(cache, ipRateKey, nextIpState, ipTtl),
        writeCacheJson(cache, globalRateKey, nextGlobalState, globalTtl),
      ]),
    );
  }

  let upstreamJson: Record<string, unknown> | null = null;
  try {
    upstreamJson = asRecord(await upstreamRes.json());
  } catch {
    upstreamJson = null;
  }

  if (upstreamRes.status === 429) {
    const retryAfterSecs = extractRetryAfter(upstreamRes, upstreamJson);
    console.warn(JSON.stringify({ event: "ml_predict_rate_limited", retryAfterSecs }));
    if (cache) {
      ctx.waitUntil(
        writeCacheJson(cache, cooldownKey, { untilMs: Date.now() + retryAfterSecs * 1000 }, retryAfterSecs),
      );
    }
    return jsonWithRetryAfter({ ok: false, error: "rate_limited", retry_after_secs: retryAfterSecs }, retryAfterSecs);
  }

  if (upstreamRes.status === 401 || upstreamRes.status === 403) {
    console.error(JSON.stringify({ event: "ml_predict_auth_failed", status: upstreamRes.status }));
    return jsonResponse({ ok: false, error: "upstream_auth_failed" }, "no-store", 503);
  }

  const errObj = asRecord(upstreamJson?.error);
  const errCode = asString(errObj?.code);
  const errMessage = asString(errObj?.message);

  if (upstreamRes.status === 400) {
    const code = errCode === "invalid_league" ? "invalid_league" : "bad_request";
    let message = errMessage || "Invalid prediction request";
    if (code === "invalid_league") {
      const details = asRecord(errObj?.details);
      const rawAvail = Array.isArray(details?.available_leagues) ? details.available_leagues : [];
      const avail = rawAvail.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
      if (avail.length > 0) {
        message = `League not trained by StashSage (available: ${avail.join(", ")})`;
      }
    }
    return jsonResponse({ ok: false, error: code, message }, "no-store", 400);
  }

  if (upstreamRes.status === 422) {
    const unsupportedPayload = {
      ok: false,
      error: errCode || "unsupported_item",
      message: errMessage || "Item rarity not supported by StashSage (Rare items only)",
    };
    if (cache) {
      ctx.waitUntil(writeCacheJson(cache, predictKey, unsupportedPayload, NO_MODEL_CACHE_TTL_SEC, 422));
    }
    return jsonResponse(unsupportedPayload, "no-store", 422);
  }

  if (upstreamRes.status === 404) {
    const noModelPayload = { ok: false, error: "no_model", message: errMessage || "No pricing model for this category" };
    if (cache) {
      ctx.waitUntil(writeCacheJson(cache, predictKey, noModelPayload, NO_MODEL_CACHE_TTL_SEC, 404));
    }
    return jsonResponse(noModelPayload, "no-store", 404);
  }

  if (upstreamRes.status === 503) {
    return jsonResponse({ ok: false, error: "league_unavailable", message: errMessage || "League unavailable" }, "no-store", 503);
  }

  if (!upstreamRes.ok || !upstreamJson) {
    console.error(JSON.stringify({ event: "ml_predict_upstream_failed", status: upstreamRes.status }));
    return jsonResponse({ ok: false, error: "upstream_failed" }, "no-store", 502);
  }

  const normalized = normalizePredictResponse(upstreamJson, false);
  if (!normalized) {
    console.error(JSON.stringify({ event: "ml_predict_invalid_payload" }));
    return jsonResponse({ ok: false, error: "upstream_failed" }, "no-store", 502);
  }

  if (cache) {
    const cachedCopy = { ...normalized, cached: true };
    ctx.waitUntil(writeCacheJson(cache, predictKey, cachedCopy, PREDICT_CACHE_TTL_SEC, 200));
  }
  return jsonResponse(normalized, "no-store", 200);
}
