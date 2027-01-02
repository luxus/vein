const HOST_NAME = "io.vein.sync";
const WATCHED_COOKIES = new Set(["POESESSID", "cf_clearance"]);
const WATCHED_DOMAINS = ["pathofexile.com", "pathofexile2.com"];
const SYNC_URLS = ["https://www.pathofexile.com", "https://pathofexile2.com"];
const DEBOUNCE_MS = 500;
const RATIOS_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_I32 = 0x7fffffff;

const ALLOWED_TRADE_HOSTS = new Set([
  "www.pathofexile.com",
  "pathofexile.com",
  "br.pathofexile.com",
  "ru.pathofexile.com",
  "th.pathofexile.com",
  "de.pathofexile.com",
  "fr.pathofexile.com",
  "es.pathofexile.com",
  "jp.pathofexile.com",
  "pathofexile.tw",
  "poe.kakaogames.com",
  "poe2.kakaogames.com",
  "pathofexile2.com",
  "www.pathofexile2.com",
  "br.pathofexile2.com",
  "ru.pathofexile2.com",
  "th.pathofexile2.com",
  "de.pathofexile2.com",
  "fr.pathofexile2.com",
  "es.pathofexile2.com",
  "jp.pathofexile2.com",
  "tr.pathofexile2.com",
]);

const ALLOWED_EXTERNAL_HOSTS = new Set([
  "www.poe2wiki.net",
  "www.poewiki.net",
  "poe2db.tw",
  "poedb.tw",
  "www.craftofexile.com",
  "poe.ninja",
  "poe2scout.com",
  "poe.re",
  "poe2.re",
  "vein.luxus.ai",
  "github.com",
]);

let debounceTimer = null;
let badgeTimer = null;
let activeSync = null;
let pendingSync = false;
let pendingForce = false;
let wasmBridgePromise = null;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

function isAllowedUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    return ALLOWED_TRADE_HOSTS.has(h) || ALLOWED_EXTERNAL_HOSTS.has(h);
  } catch {
    return false;
  }
}

function getWasmBridge() {
  if (!wasmBridgePromise) {
    wasmBridgePromise = (async () => {
      const url = chrome.runtime.getURL("ext.wasm");
      const res = await fetch(url);
      const bytes = await res.arrayBuffer();
      const { module, instance: { exports: e } } = await WebAssembly.instantiate(bytes, {});
      if (WebAssembly.Module.imports(module).length !== 0) {
        throw new Error("Unexpected WASM host imports in ext.wasm");
      }
      if (typeof e.__wasm_call_ctors === "function") e.__wasm_call_ctors();

      function alloc(len) {
        if (!Number.isSafeInteger(len) || len <= 0 || len > MAX_I32) {
          throw new RangeError(`Invalid WASM alloc size: ${len}`);
        }
        const ptr = e.blood_alloc(len, 16) >>> 0;
        if (!ptr) throw new Error(`WASM alloc failed (${len} bytes)`);
        return ptr;
      }

      function free(ptr, len) {
        if (ptr && len > 0) e.blood_free(ptr, len);
      }

      function withInput(str, fn) {
        const buf = encoder.encode(str || "");
        const cap = Math.max(buf.length, 1);
        const ptr = alloc(cap);
        try {
          if (buf.length > 0) new Uint8Array(e.memory.buffer, ptr, buf.length).set(buf);
          return fn(ptr, buf.length);
        } finally {
          free(ptr, cap);
        }
      }

      function readOut(cap, fn) {
        const ptr = alloc(cap);
        try {
          const n = (fn(ptr, cap) ?? 0) >>> 0;
          if (n === 0 || n > cap) return "";
          return decoder.decode(new Uint8Array(e.memory.buffer, ptr, n));
        } finally {
          free(ptr, cap);
        }
      }

      return {
        parsePoeNinja(rawJson, league, nowMs) {
          return withInput(rawJson, (pRaw, lRaw) =>
            withInput(league || "", (pLg, lLg) => {
              const out = readOut(131072, (pOut, lOut) =>
                e.vein_ext_parse_poe_ninja(pRaw, lRaw, pLg, lLg, BigInt(Math.max(0, Math.round(nowMs || 0))), pOut, lOut),
              );
              return out ? JSON.parse(out) : { league: league || "", updated_ms: nowMs || 0, entries: [] };
            }),
          );
        },
        convertPrice(tableJson, amount, currencyText) {
          if (!Number.isFinite(amount) || amount <= 0 || !currencyText) return null;
          return withInput(tableJson, (pTab, lTab) =>
            withInput(currencyText, (pCur, lCur) => {
              const out = readOut(2048, (pOut, lOut) =>
                e.vein_ext_convert_price(pTab, lTab, Number(amount), pCur, lCur, pOut, lOut),
              );
              return out ? JSON.parse(out) : null;
            }),
          );
        },
        formatCoe(itemInput) {
          return withInput(JSON.stringify(itemInput), (pIn, lIn) => {
            const out = readOut(65536, (pOut, lOut) => e.vein_ext_format_coe(pIn, lIn, pOut, lOut));
            return out ? JSON.parse(out) : { supported: false, reason: "Empty output", text: "" };
          });
        },
        socketWarning(ilvl, sockets, isArmour) {
          return readOut(256, (pOut, lOut) =>
            e.vein_ext_socket_warning(ilvl >>> 0, sockets >>> 0, isArmour ? 1 : 0, pOut, lOut),
          );
        },
        parseTradeUrl(rawUrl) {
          return withInput(rawUrl || "", (pUrl, lUrl) => {
            const out = readOut(4096, (pOut, lOut) => e.vein_ext_parse_trade_url(pUrl, lUrl, pOut, lOut));
            return out ? JSON.parse(out) : { ok: false };
          });
        },
        rewriteTradeUrl(rawUrl, host, realm, league) {
          return withInput(rawUrl || "", (pUrl, lUrl) =>
            withInput(host || "", (pH, lH) =>
              withInput(realm || "", (pR, lR) =>
                withInput(league || "", (pL, lL) =>
                  readOut(4096, (pOut, lOut) =>
                    e.vein_ext_rewrite_trade_url(pUrl, lUrl, pH, lH, pR, lR, pL, lL, pOut, lOut),
                  ),
                ),
              ),
            ),
          );
        },
        chunkSync(raw, maxBytes = 7000) {
          return withInput(raw || "", (pIn, lIn) => {
            const out = readOut(524288, (pOut, lOut) =>
              e.vein_ext_chunk_sync(pIn, lIn, BigInt(maxBytes >>> 0), pOut, lOut),
            );
            return out ? JSON.parse(out) : { count: 0, chunks: [] };
          });
        },
      };
    })().catch((err) => {
      wasmBridgePromise = null;
      throw err;
    });
  }
  return wasmBridgePromise;
}

function isWatchedDomain(domain) {
  const normalized = (domain || "").replace(/^\./, "").toLowerCase();
  return WATCHED_DOMAINS.some((d) => normalized === d || normalized.endsWith(`.${d}`));
}

function isPrimaryDomain(domain) {
  const normalized = (domain || "").replace(/^\./, "").toLowerCase();
  return normalized === "pathofexile.com" || normalized.endsWith(".pathofexile.com");
}

async function getCookieValue(name) {
  let matches = [];
  try {
    matches = await chrome.cookies.getAll({ name, partitionKey: {} });
  } catch {
    try {
      matches = await chrome.cookies.getAll({ name });
    } catch {
      matches = [];
    }
  }
  const candidates = matches
    .filter((c) => isWatchedDomain(c.domain) && typeof c.value === "string" && c.value.trim().length > 0)
    .sort((a, b) => {
      const aPrimary = isPrimaryDomain(a.domain) ? 1 : 0;
      const bPrimary = isPrimaryDomain(b.domain) ? 1 : 0;
      if (aPrimary !== bPrimary) return bPrimary - aPrimary;
      return (b.expirationDate || 0) - (a.expirationDate || 0);
    });
  if (candidates.length > 0) return candidates[0].value.trim();

  for (const url of SYNC_URLS) {
    try {
      const cookie = await chrome.cookies.get({ url, name });
      if (cookie && typeof cookie.value === "string" && cookie.value.trim()) {
        return cookie.value.trim();
      }
    } catch {
      // Ignore host lookup failure and try the next origin.
    }
  }
  return null;
}

async function readSessionCookies() {
  const [poesessid, cf_clearance] = await Promise.all([
    getCookieValue("POESESSID"),
    getCookieValue("cf_clearance"),
  ]);
  return {
    poesessid,
    cf_clearance,
    user_agent: navigator.userAgent || "",
  };
}

async function sha256Hex(input) {
  const data = encoder.encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function sendNative(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(HOST_NAME, payload, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message || "native host unreachable"));
        return;
      }
      resolve(response || { ok: false, error: "empty response" });
    });
  });
}

function flashBadge(ok) {
  if (badgeTimer) clearTimeout(badgeTimer);
  chrome.action.setBadgeText({ text: ok ? "OK" : "!" });
  chrome.action.setBadgeBackgroundColor({ color: ok ? "#2e7d32" : "#b71c1c" });
  badgeTimer = setTimeout(() => {
    chrome.action.setBadgeText({ text: "" });
    badgeTimer = null;
  }, 4000);
}

async function recordStatus(status) {
  await chrome.storage.local.set({ lastSync: status });
}

async function runSync(force) {
  const cookies = await readSessionCookies();
  if (!cookies.poesessid && !cookies.cf_clearance) {
    const status = {
      ok: false,
      time: new Date().toISOString(),
      has_poesessid: false,
      has_cf_clearance: false,
      daemon_notified: false,
      error: "No POESESSID or cf_clearance cookie found in browser.",
    };
    await recordStatus(status);
    if (force) flashBadge(false);
    return status;
  }

  const fingerprint = await sha256Hex(
    `${cookies.poesessid || ""}|${cookies.cf_clearance || ""}|${cookies.user_agent}`,
  );
  if (!force) {
    const cached = await chrome.storage.session.get("lastFingerprint");
    if (cached.lastFingerprint === fingerprint) {
      const prev = await chrome.storage.local.get("lastSync");
      return (
        prev.lastSync || {
          ok: true,
          skipped: true,
          has_poesessid: Boolean(cookies.poesessid),
          has_cf_clearance: Boolean(cookies.cf_clearance),
        }
      );
    }
  }

  try {
    const resp = await sendNative({
      type: "sync",
      poesessid: cookies.poesessid,
      cf_clearance: cookies.cf_clearance,
      user_agent: cookies.user_agent,
    });
    const status = {
      ok: Boolean(resp.ok),
      time: new Date().toISOString(),
      daemon_notified: Boolean(resp.daemon_notified),
      has_poesessid: Boolean(resp.has_poesessid ?? cookies.poesessid),
      has_cf_clearance: Boolean(resp.has_cf_clearance ?? cookies.cf_clearance),
      error: resp.ok ? null : resp.error || "Sync rejected",
    };
    if (resp.ok) await chrome.storage.session.set({ lastFingerprint: fingerprint });
    await recordStatus(status);
    flashBadge(status.ok);
    return status;
  } catch (err) {
    const status = {
      ok: false,
      time: new Date().toISOString(),
      daemon_notified: false,
      has_poesessid: Boolean(cookies.poesessid),
      has_cf_clearance: Boolean(cookies.cf_clearance),
      error: err instanceof Error ? err.message : String(err),
    };
    await recordStatus(status);
    flashBadge(false);
    return status;
  }
}

function syncNow(force) {
  if (activeSync) {
    pendingSync = true;
    pendingForce = pendingForce || Boolean(force);
    return activeSync;
  }
  activeSync = (async () => {
    let result = await runSync(Boolean(force));
    while (pendingSync) {
      const nextForce = pendingForce;
      pendingSync = false;
      pendingForce = false;
      result = await runSync(nextForce);
    }
    return result;
  })().finally(() => {
    activeSync = null;
  });
  return activeSync;
}

async function getStatus() {
  const [cookies, stored] = await Promise.all([
    readSessionCookies(),
    chrome.storage.local.get("lastSync"),
  ]);
  let hostOk = false;
  let daemonRunning = false;
  let hostError = null;
  try {
    const ping = await sendNative({ type: "ping" });
    hostOk = Boolean(ping.ok);
    daemonRunning = Boolean(ping.daemon_running);
  } catch (err) {
    hostError = err instanceof Error ? err.message : String(err);
  }
  return {
    has_poesessid: Boolean(cookies.poesessid),
    has_cf_clearance: Boolean(cookies.cf_clearance),
    host_ok: hostOk,
    daemon_running: daemonRunning,
    host_error: hostError,
    last_sync: stored.lastSync || null,
  };
}

async function loadExtState() {
  const [local, syncAll] = await Promise.all([
    chrome.storage.local.get(["veinExtState", "veinExtHistory"]),
    chrome.storage.sync.get(null),
  ]);
  let state = local.veinExtState || null;
  if (!state && syncAll.vein_ext_meta && Number.isInteger(syncAll.vein_ext_meta.count)) {
    const parts = [];
    for (let i = 0; i < syncAll.vein_ext_meta.count; i++) {
      const chunk = syncAll[`vein_ext_c_${i}`];
      if (typeof chunk === "string") parts.push(chunk);
    }
    if (parts.length === syncAll.vein_ext_meta.count) {
      try {
        state = JSON.parse(parts.join(""));
      } catch {
        state = null;
      }
    }
  }
  return {
    state,
    lastSyncAt: syncAll.vein_ext_meta?.updatedAt || 0,
    history: Array.isArray(local.veinExtHistory) ? local.veinExtHistory : [],
  };
}

async function saveExtState(payloadStr) {
  let parsed = null;
  try {
    parsed = JSON.parse(payloadStr);
  } catch {
    return { ok: false, error: "Invalid state JSON" };
  }
  await chrome.storage.local.set({ veinExtState: parsed });
  let lastSyncAt = 0;
  if (parsed?.settings?.browser_sync_enabled) {
    try {
      const wasm = await getWasmBridge();
      const env = wasm.chunkSync(payloadStr, 7000);
      const oldSync = await chrome.storage.sync.get(null);
      const toRemove = Object.keys(oldSync).filter((k) => k.startsWith("vein_ext_c_"));
      if (toRemove.length > 0) await chrome.storage.sync.remove(toRemove);
      lastSyncAt = Date.now();
      const toSet = { vein_ext_meta: { count: env.count, updatedAt: lastSyncAt } };
      for (let i = 0; i < env.chunks.length; i++) {
        toSet[`vein_ext_c_${i}`] = env.chunks[i];
      }
      await chrome.storage.sync.set(toSet);
    } catch {
      // Keep local storage intact if browser sync quota is exceeded.
    }
  }
  return { ok: true, lastSyncAt };
}

async function fetchCurrencyRatios(league, version, force) {
  const cleanLeague = (league || "Standard").replace(/^(?:poe2|xbox|sony)\//i, "").trim() || "Standard";
  const ver = version === "1" ? "1" : "2";
  const cacheKey = `veinRates:${ver}:${cleanLeague.toLowerCase()}`;
  const stored = await chrome.storage.local.get(cacheKey);
  const cached = stored[cacheKey];
  if (!force && cached && Date.now() - (cached.updated_ms || 0) < RATIOS_CACHE_TTL_MS && cached.entries?.length) {
    return cached;
  }
  const url = ver === "1"
    ? `https://poe.ninja/api/data/currencyoverview?league=${encodeURIComponent(cleanLeague)}&type=Currency`
    : `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=${encodeURIComponent(cleanLeague)}&type=Currency`;
  try {
    const resp = await fetch(url, { headers: { Accept: "application/json" } });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const rawText = await resp.text();
    const wasm = await getWasmBridge();
    const table = wasm.parsePoeNinja(rawText, cleanLeague, Date.now());
    if (table.entries?.length > 0) {
      await chrome.storage.local.set({ [cacheKey]: table });
    }
    return table;
  } catch {
    return cached || { league: cleanLeague, version: ver, updated_ms: 0, entries: [] };
  }
}

async function handleMessage(message, sender) {
  if (!message || typeof message !== "object") return null;
  switch (message.type) {
    case "sync-now":
      return syncNow(true);
    case "get-status":
      return getStatus();
    case "load-ext-state":
      return loadExtState();
    case "save-ext-state":
      return saveExtState(message.payload || "{}");
    case "save-history": {
      const list = Array.isArray(message.history) ? message.history.slice(0, 120) : [];
      await chrome.storage.local.set({ veinExtHistory: list });
      return { ok: true };
    }
    case "open-tab":
      if (isAllowedUrl(message.url)) {
        await chrome.tabs.create({ url: message.url, active: true });
        return { ok: true };
      }
      return { ok: false, error: "Blocked URL" };
    case "open-bg-tabs": {
      const urls = Array.isArray(message.urls) ? message.urls.filter(isAllowedUrl) : [];
      for (const u of urls) await chrome.tabs.create({ url: u, active: false });
      return { ok: true, opened: urls.length };
    }
    case "open-window":
      if (isAllowedUrl(message.url)) {
        await chrome.windows.create({ url: message.url });
        return { ok: true };
      }
      return { ok: false, error: "Blocked URL" };
    case "navigate-tab":
      if (isAllowedUrl(message.url) && sender?.tab?.id != null) {
        await chrome.tabs.update(sender.tab.id, { url: message.url });
        return { ok: true };
      }
      return { ok: false, error: "Blocked URL" };
    case "parse-trade-url": {
      const wasm = await getWasmBridge();
      return wasm.parseTradeUrl(message.url || "");
    }
    case "fetch-currency-ratios":
      return fetchCurrencyRatios(message.league || "Standard", message.version || "2", Boolean(message.force));
    case "convert-prices-batch": {
      const wasm = await getWasmBridge();
      const tableJson = JSON.stringify(message.table || { entries: [] });
      const items = Array.isArray(message.items) ? message.items : [];
      const results = {};
      for (const it of items) {
        if (!it || !it.id) continue;
        results[it.id] = wasm.convertPrice(tableJson, Number(it.amount), String(it.currency || ""));
      }
      return { ok: true, results };
    }
    case "format-coe": {
      const wasm = await getWasmBridge();
      return wasm.formatCoe(message.item || {});
    }
    case "socket-warning": {
      const wasm = await getWasmBridge();
      return {
        warning: wasm.socketWarning(Number(message.ilvl) || 0, Number(message.sockets) || 0, Boolean(message.isArmour)),
      };
    }
    default:
      return null;
  }
}

chrome.cookies.onChanged.addListener((changeInfo) => {
  if (changeInfo.removed) return;
  const cookie = changeInfo.cookie;
  if (!cookie || !WATCHED_COOKIES.has(cookie.name)) return;
  if (!isWatchedDomain(cookie.domain)) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void syncNow(false);
  }, DEBOUNCE_MS);
});

chrome.runtime.onStartup.addListener(() => {
  void chrome.action.setBadgeText({ text: "" });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;
  void handleMessage(message, sender).then(sendResponse, (err) => {
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
  });
  return true;
});
