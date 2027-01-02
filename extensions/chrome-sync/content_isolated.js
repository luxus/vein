(() => {
  if (document.getElementById("vein-trade-overlay-host")) return;

  const NONCE = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  document.documentElement.setAttribute("data-vein-nonce", NONCE);

  const DEFAULT_SETTINGS = {
    panel_mode: "Overlay",
    dock: "Right",
    collapsed: false,
    width_px: 430,
    restore_top_pct: 50,
    text_scale: "Medium",
    auto_fuzzy: true,
    filter_plus_controls: true,
    show_quick_filters: true,
    quick_filters_placement: "Page",
    show_bulk_sellers: true,
    show_pinned_items: true,
    show_history: true,
    equivalent_pricing: true,
    valdo_reward_pricing: false,
    always_show_result_actions: false,
    highlight_active_stats: true,
    highlight_color_rgb: 0xff3b52,
    finer_filters: true,
    poe2_copy: true,
    mageblood_legacy: true,
    coe_copy: true,
    coe_include_desecrated: false,
    wiki_links: true,
    socket_warnings: true,
    bookmark_categories_enabled: true,
    layout: "Classic",
    classic_actions: 1 | 2 | 4 | 8 | 32 | 128 | 256,
    compact_actions: 8 | 32 | 128,
    minimal_actions: 32 | 128,
    browser_sync_enabled: true,
  };

  let settings = { ...DEFAULT_SETTINGS };
  let folders = [];
  let history = [];
  let pinned = [];
  let bulkSellers = [];
  let rateTable = { league: "Standard", version: "2", updated_ms: 0, entries: [] };
  let lastUrl = "";
  let recommendedTitle = "";
  let overlayReady = false;
  let mainReady = false;
  let hostEl = null;
  let iframeEl = null;
  let restoreEl = null;
  let restoreChevEl = null;
  let restoreBadgeEl = null;

  function isContextAlive() {
    try {
      return Boolean(chrome?.runtime?.id);
    } catch {
      return false;
    }
  }

  async function safeSendMessage(msg) {
    if (!isContextAlive()) return null;
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch {
      return null;
    }
  }

  function toBloodStatus(raw) {
    return {
      has_poesessid: Boolean(raw?.has_poesessid),
      has_cf_clearance: Boolean(raw?.has_cf_clearance),
      host_ok: Boolean(raw?.host_ok),
      daemon_running: Boolean(raw?.daemon_running),
      host_error: raw?.host_error || "",
      last_sync_time: raw?.last_sync?.time || "",
      last_sync_error: raw?.last_sync?.error || "",
      daemon_notified: Boolean(raw?.last_sync?.daemon_notified),
    };
  }

  function rgbToHex(rgb) {
    const val = (Number(rgb) || 0xff3b52) & 0xffffff;
    return `#${val.toString(16).padStart(6, "0").toUpperCase()}`;
  }

  function rgbToRgba(rgb, alpha) {
    const val = (Number(rgb) || 0xff3b52) & 0xffffff;
    const r = (val >> 16) & 255;
    const g = (val >> 8) & 255;
    const b = val & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function postToOverlay(event) {
    if (!overlayReady || !iframeEl?.contentWindow) return;
    iframeEl.contentWindow.postMessage(
      { source: "vein-ext-host", nonce: NONCE, type: "host-event", event },
      "*",
    );
  }

  function postToMain(type, detail) {
    document.dispatchEvent(
      new CustomEvent("vein-ext-to-main", {
        detail: JSON.stringify({ nonce: NONCE, type, ...detail }),
      }),
    );
  }

  function clampWidth(w) {
    return Math.max(300, Math.min(560, Math.round(Number(w) || 430)));
  }

  function clampPct(p) {
    return Math.max(8, Math.min(92, Math.round(Number(p) || 50)));
  }

  function applyThemeVars() {
    const root = document.documentElement;
    root.style.setProperty("--vein-highlight-color", rgbToHex(settings.highlight_color_rgb));
    root.style.setProperty("--vein-highlight-bg", rgbToRgba(settings.highlight_color_rgb, 0.2));
    document.body?.classList.toggle("vein-always-show-actions", Boolean(settings.always_show_result_actions));
  }

  function applyLayout() {
    applyThemeVars();
    if (!hostEl || !restoreEl) return;
    const isOverlay = settings.panel_mode !== "Push";
    const dock = settings.dock === "Left" ? "left" : "right";
    const width = clampWidth(settings.width_px);
    const collapsed = Boolean(settings.collapsed);
    const topPct = clampPct(settings.restore_top_pct);

    hostEl.dataset.mode = isOverlay ? "overlay" : "push";
    hostEl.dataset.dock = dock;
    hostEl.dataset.collapsed = collapsed ? "true" : "false";
    hostEl.style.width = `${width}px`;

    restoreEl.dataset.dock = dock;
    restoreEl.style.top = `${topPct}%`;
    restoreEl.style.display = collapsed ? "flex" : "none";
    if (restoreChevEl) restoreChevEl.textContent = dock === "right" ? "◀" : "▶";

    document.documentElement.style.setProperty("--vein-overlay-width", `${width}px`);
    document.documentElement.classList.toggle("vein-push-left", !isOverlay && !collapsed && dock === "left");
    document.documentElement.classList.toggle("vein-push-right", !isOverlay && !collapsed && dock === "right");
    updateRestoreBadge();
  }

  function updateRestoreBadge() {
    if (!restoreBadgeEl) return;
    const count = pinned.length + bulkSellers.filter((g) => (g.items?.length || 0) >= 2).length;
    restoreBadgeEl.textContent = count > 0 ? String(count) : "";
    restoreBadgeEl.style.display = count > 0 ? "inline-flex" : "none";
  }

  function formatHistoryMeta(ms) {
    const d = new Date(ms);
    const now = new Date();
    const startOfDay = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
    const diffDays = Math.round((startOfDay(now).getTime() - startOfDay(d).getTime()) / 86400000);
    let dayGroup = "Today";
    if (diffDays === 1) dayGroup = "Yesterday";
    else if (diffDays > 1 && diffDays < 7) dayGroup = new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(d);
    else if (diffDays >= 7) dayGroup = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(d);

    const diffMin = Math.round((ms - Date.now()) / 60000);
    const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
    let relative = rtf.format(diffMin, "minute");
    if (Math.abs(diffMin) >= 60) {
      const diffHr = Math.round(diffMin / 60);
      relative = Math.abs(diffHr) >= 24 ? rtf.format(Math.round(diffHr / 24), "day") : rtf.format(diffHr, "hour");
    }
    const formatted = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(d);
    return { day_group: dayGroup, relative_time: relative, formatted_time: formatted };
  }

  function findActiveBookmarkId(url) {
    for (const f of folders) {
      for (const it of f.items || []) {
        if (!it.url) continue;
        if (url === it.url || (it.slug && url.includes(`/${it.slug}`))) {
          return it.id;
        }
      }
    }
    return "";
  }

  function formatSyncTimestamp(ms) {
    if (!ms) return "";
    try {
      return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));
    } catch {
      return "";
    }
  }

  function mountShell() {
    if (hostEl || !document.body) return;

    hostEl = document.createElement("aside");
    hostEl.id = "vein-trade-overlay-host";

    const handle = document.createElement("div");
    handle.className = "vein-resize-handle";
    handle.title = "Drag to resize Vein overlay";

    let resizing = false;
    let startX = 0;
    let startW = 430;
    handle.addEventListener("pointerdown", (e) => {
      resizing = true;
      startX = e.clientX;
      startW = clampWidth(settings.width_px);
      handle.setPointerCapture(e.pointerId);
      if (iframeEl) iframeEl.style.pointerEvents = "none";
    });
    handle.addEventListener("pointermove", (e) => {
      if (!resizing) return;
      const dx = e.clientX - startX;
      const delta = settings.dock === "Left" ? dx : -dx;
      settings.width_px = clampWidth(startW + delta);
      applyLayout();
    });
    const endResize = () => {
      if (!resizing) return;
      resizing = false;
      if (iframeEl) iframeEl.style.pointerEvents = "";
      void persistLocalState();
    };
    handle.addEventListener("pointerup", endResize);
    handle.addEventListener("pointercancel", endResize);

    iframeEl = document.createElement("iframe");
    iframeEl.id = "vein-trade-overlay-frame";
    iframeEl.src = `${chrome.runtime.getURL("overlay.html")}?nonce=${encodeURIComponent(NONCE)}`;
    iframeEl.setAttribute("allow", "clipboard-write");

    hostEl.append(handle, iframeEl);
    document.body.appendChild(hostEl);

    // Vertically draggable edge restore tab (when minimized).
    restoreEl = document.createElement("button");
    restoreEl.id = "vein-floating-restore-btn";
    restoreEl.type = "button";
    restoreEl.title = "Open Vein Trade (Alt+V) — drag to reposition";
    const img = document.createElement("img");
    img.src = chrome.runtime.getURL("icons/icon48.png");
    img.className = "vein-floater-logo";
    img.alt = "Vein";
    restoreChevEl = document.createElement("span");
    restoreChevEl.className = "vein-floater-chev";
    restoreChevEl.textContent = "◀";
    restoreBadgeEl = document.createElement("span");
    restoreBadgeEl.className = "vein-floater-badge";
    restoreEl.append(img, restoreChevEl, restoreBadgeEl);

    let dragging = false;
    let dragged = false;
    let dragStartY = 0;
    let dragStartPct = 50;
    restoreEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      dragging = true;
      dragged = false;
      dragStartY = e.clientY;
      dragStartPct = clampPct(settings.restore_top_pct);
      restoreEl.setPointerCapture(e.pointerId);
    });
    restoreEl.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dy = e.clientY - dragStartY;
      if (Math.abs(dy) > 4) dragged = true;
      const pct = dragStartPct + (dy / Math.max(window.innerHeight, 300)) * 100;
      settings.restore_top_pct = clampPct(pct);
      restoreEl.style.top = `${settings.restore_top_pct}%`;
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      if (dragged) {
        postToOverlay({ kind: "restore_top_pct", restore_top_pct: settings.restore_top_pct });
        void persistLocalState();
      }
    };
    restoreEl.addEventListener("pointerup", endDrag);
    restoreEl.addEventListener("pointercancel", endDrag);
    restoreEl.addEventListener("click", () => {
      if (dragged) {
        dragged = false;
        return;
      }
      settings.collapsed = false;
      applyLayout();
      postToOverlay({ kind: "state", settings });
      void persistLocalState();
    });

    document.body.appendChild(restoreEl);
    applyLayout();
  }

  async function persistLocalState() {
    const payload = JSON.stringify({ schema: 3, version: "0.3.3", settings, folders });
    await safeSendMessage({ type: "save-ext-state", payload });
  }

  async function syncRates(league, version, force) {
    const targetLeague = league || "Standard";
    const resp = await safeSendMessage({
      type: "fetch-currency-ratios",
      league: targetLeague,
      version: version || "2",
      force: Boolean(force),
    });
    if (resp && Array.isArray(resp.entries)) {
      rateTable = resp;
      postToOverlay({
        kind: "rates",
        rates_count: resp.entries.length,
        rates_league: resp.league || targetLeague,
      });
      postToMain("rates", { table: resp });
    }
  }

  function enrichHistory(list) {
    return (list || []).map((h) => ({
      ...h,
      ...formatHistoryMeta(h.visited_at_ms || Date.now()),
    }));
  }

  async function updatePageContext(isNewSearch) {
    if (!isContextAlive()) return;
    const url = window.location.href;
    const parsed = await safeSendMessage({ type: "parse-trade-url", url });
    if (!isContextAlive()) return;
    const hostLow = window.location.hostname.toLowerCase();
    const pathLow = window.location.pathname.toLowerCase();
    const isFallbackPoe2 =
      hostLow === "pathofexile2.com" ||
      hostLow.endsWith(".pathofexile2.com") ||
      hostLow === "poe2.kakaogames.com" ||
      pathLow.includes("/trade2") ||
      pathLow.includes("/poe2");
    const ver = parsed?.version || (isFallbackPoe2 ? "2" : "1");
    const league = parsed?.league || "Standard";
    const pageTitle = document.title.replace(/\s*-\s*Path of Exile.*$/i, "").trim() || (ver === "2" ? "PoE 2 Trade" : "PoE 1 Trade");
    const ctx = {
      url,
      host: parsed?.host || window.location.hostname,
      realm: parsed?.realm || (ver === "2" ? "poe2" : "pc"),
      league,
      query_id: parsed?.query_id || "",
      route: parsed?.route || "search",
      version: ver,
      page_title: pageTitle,
      recommended_title: recommendedTitle || pageTitle,
    };
    postToOverlay({ kind: "page_context", page_context: ctx });
    postToOverlay({ kind: "active_bookmark", active_bookmark_id: findActiveBookmarkId(url) });
    postToMain("context", { context: ctx });

    if (isNewSearch) {
      pinned = [];
      postToOverlay({ kind: "pinned", pinned });
      postToMain("sync-pins", { rowIds: [] });
      updateRestoreBadge();
    }

    if (ctx.query_id && !history.some((h) => h.query_id === ctx.query_id && h.league === ctx.league)) {
      const nowMs = Date.now();
      history.unshift({
        id: `h_${nowMs}`,
        title: recommendedTitle || `${pageTitle} · ${ctx.query_id.slice(0, 6)}`,
        url,
        version: ver,
        league: ctx.league,
        query_id: ctx.query_id,
        visited_at_ms: nowMs,
      });
      history = history.slice(0, 120);
      postToOverlay({ kind: "history", history: enrichHistory(history) });
      void safeSendMessage({ type: "save-history", history });
    }

    if (rateTable.league.toLowerCase() !== league.toLowerCase() || rateTable.version !== ver || !rateTable.entries?.length) {
      void syncRates(league, ver, false);
    }
  }

  async function handleBloodAction(action) {
    if (!action || typeof action !== "object") return;
    switch (action.kind) {
      case "save_state": {
        try {
          const parsed = JSON.parse(action.payload || "{}");
          if (parsed.settings) settings = { ...settings, ...parsed.settings };
          if (Array.isArray(parsed.folders)) folders = parsed.folders;
          applyLayout();
          postToMain("settings", { settings });
          const res = await safeSendMessage({ type: "save-ext-state", payload: action.payload });
          if (res?.lastSyncAt) {
            postToOverlay({ kind: "last_sync_display", last_sync_display: formatSyncTimestamp(res.lastSyncAt) });
          }
        } catch {
          // Ignore malformed state JSON.
        }
        break;
      }
      case "save_history": {
        try {
          history = JSON.parse(action.payload || "[]");
          await safeSendMessage({ type: "save-history", history });
        } catch {
          // Ignore malformed history JSON.
        }
        break;
      }
      case "open_url":
        void safeSendMessage({ type: "open-tab", url: action.url });
        break;
      case "open_bg_tab":
        void safeSendMessage({ type: "open-bg-tabs", urls: [action.url] });
        break;
      case "open_bg_tabs":
        void safeSendMessage({ type: "open-bg-tabs", urls: action.urls || [] });
        break;
      case "open_window":
        void safeSendMessage({ type: "open-window", url: action.url });
        break;
      case "navigate_tab":
        if (action.url) window.location.href = action.url;
        break;
      case "copy_text":
        try {
          await navigator.clipboard.writeText(action.text || "");
        } catch {
          // Ignore denied clipboard write when unfocused.
        }
        break;
      case "sync_now": {
        const res = await safeSendMessage({ type: "sync-now" });
        const st = await safeSendMessage({ type: "get-status" });
        if (!res && !st) return;
        postToOverlay({ kind: "sync_status", sync_status: toBloodStatus(st) });
        postToOverlay({
          kind: res?.ok ? "toast" : "error",
          message: res?.ok
            ? res.daemon_notified ? "Synced & vein reloaded." : "Saved locally (mode 0600)."
            : res?.error || "Sync failed",
        });
        break;
      }
      case "refresh_rates":
        await syncRates(rateTable.league || "Standard", rateTable.version || "2", true);
        postToOverlay({ kind: "toast", message: "Currency ratios refreshed." });
        break;
      case "scroll_to_row":
      case "direct_buy_row":
      case "refresh_bulk_sellers":
      case "merge_filters":
      case "apply_preset":
      case "set_buyout_preset":
      case "clear_buyout":
        postToMain(action.kind, action);
        break;
      case "unpin_row":
        pinned = pinned.filter((p) => p.row_id !== action.row_id);
        postToOverlay({ kind: "pinned", pinned });
        postToMain("sync-pins", { rowIds: pinned.map((p) => p.row_id) });
        updateRestoreBadge();
        break;
      case "clear_pins":
        pinned = [];
        postToOverlay({ kind: "pinned", pinned });
        postToMain("sync-pins", { rowIds: [] });
        updateRestoreBadge();
        break;
      default:
        break;
    }
  }

  async function hydrateOverlay() {
    const [extData, statusRaw] = await Promise.all([
      safeSendMessage({ type: "load-ext-state" }),
      safeSendMessage({ type: "get-status" }),
    ]);
    if (!isContextAlive()) return;
    if (extData?.state?.settings) settings = { ...DEFAULT_SETTINGS, ...extData.state.settings };
    if (Array.isArray(extData?.state?.folders)) folders = extData.state.folders;
    if (Array.isArray(extData?.history)) history = extData.history;
    applyLayout();

    postToOverlay({
      kind: "state",
      now_ms: Date.now(),
      settings,
      folders: folders.length > 0 ? folders : undefined,
      history: enrichHistory(history),
      sync_status: toBloodStatus(statusRaw),
      last_sync_display: formatSyncTimestamp(extData?.lastSyncAt),
      active_bookmark_id: findActiveBookmarkId(window.location.href),
    });
    if (mainReady) {
      postToMain("settings", { settings });
      if (rateTable.entries?.length) postToMain("rates", { table: rateTable });
    }
    await updatePageContext(false);
    if (mainReady) postToMain("refresh-bulk", {});
  }

  window.addEventListener("message", (event) => {
    if (event.source !== iframeEl?.contentWindow) return;
    const data = event.data;
    if (!data || data.source !== "vein-ext-overlay" || data.nonce !== NONCE) return;
    if (data.type === "overlay-ready") {
      overlayReady = true;
      void hydrateOverlay();
    } else if (data.type === "blood-action" && data.action) {
      void handleBloodAction(data.action);
    }
  });

  document.addEventListener("vein-ext-from-main", async (event) => {
    let msg = null;
    try {
      msg = JSON.parse(event.detail || "{}");
    } catch {
      return;
    }
    if (!msg || msg.nonce !== NONCE) return;

    switch (msg.type) {
      case "main-ready":
        mainReady = true;
        postToMain("settings", { settings });
        postToMain("sync-pins", { rowIds: pinned.map((p) => p.row_id) });
        if (rateTable.entries?.length) postToMain("rates", { table: rateTable });
        postToMain("refresh-bulk", {});
        break;
      case "smart-title":
        recommendedTitle = msg.title || "";
        break;
      case "url-changed":
        if (window.location.href !== lastUrl) {
          lastUrl = window.location.href;
          void updatePageContext(true);
        }
        break;
      case "toggle-pin": {
        const item = msg.item;
        if (!item?.row_id) return;
        const exists = pinned.some((p) => p.row_id === item.row_id);
        pinned = exists ? pinned.filter((p) => p.row_id !== item.row_id) : [item, ...pinned];
        postToOverlay({ kind: "pinned", pinned });
        postToMain("sync-pins", { rowIds: pinned.map((p) => p.row_id) });
        updateRestoreBadge();
        break;
      }
      case "bulk-sellers":
        bulkSellers = Array.isArray(msg.groups) ? msg.groups : [];
        postToOverlay({ kind: "bulk_sellers", bulk_sellers: bulkSellers });
        updateRestoreBadge();
        break;
      case "convert-prices": {
        const resp = await safeSendMessage({
          type: "convert-prices-batch",
          table: rateTable,
          items: msg.items || [],
        });
        if (resp?.ok) postToMain("price-equivalents", { results: resp.results });
        break;
      }
      case "format-coe": {
        const res = await safeSendMessage({ type: "format-coe", item: msg.item });
        if (res) postToMain("coe-result", { reqId: msg.reqId, result: res });
        break;
      }
      case "socket-warning": {
        const res = await safeSendMessage({
          type: "socket-warning",
          ilvl: msg.ilvl,
          sockets: msg.sockets,
          isArmour: msg.isArmour,
        });
        if (res) postToMain("socket-warning-result", { rowId: msg.rowId, warning: res?.warning || "" });
        break;
      }
      case "open-url":
        void safeSendMessage({ type: "open-tab", url: msg.url });
        break;
      default:
        break;
    }
  });

  // Alt+V toggles overlay visibility globally on trade pages.
  window.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "v") {
      e.preventDefault();
      settings.collapsed = !settings.collapsed;
      applyLayout();
      postToOverlay({ kind: "state", settings });
      void persistLocalState();
    }
  });

  lastUrl = window.location.href;
  const urlPollTimer = setInterval(() => {
    if (!isContextAlive()) {
      clearInterval(urlPollTimer);
      return;
    }
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      void updatePageContext(true);
    }
  }, 600);

  if (document.body) {
    mountShell();
  } else {
    document.addEventListener("DOMContentLoaded", mountShell, { once: true });
  }
})();
