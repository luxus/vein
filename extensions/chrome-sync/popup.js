const decoder = new TextDecoder();
let replyToBlood = null;
const pendingEvents = [];

function flushEvents() {
  if (!replyToBlood) return;
  while (pendingEvents.length > 0) {
    const ev = pendingEvents.shift();
    replyToBlood(JSON.stringify(ev));
  }
}

function sendHostEvent(ev) {
  pendingEvents.push(ev);
  flushEvents();
}

function showFatalError(err) {
  const root = document.getElementById("vein-popup");
  if (!root) return;
  root.innerHTML = "";
  const box = document.createElement("div");
  box.style.cssText =
    "margin:14px;padding:12px;border:1px solid #ff3b52;border-radius:10px;background:#171014;color:#f4ecee;font:12px/1.45 Inter,system-ui,sans-serif;";
  const title = document.createElement("strong");
  title.style.color = "#ff3b52";
  title.textContent = "Vein popup failed to start";
  const detail = document.createElement("p");
  detail.style.cssText = "margin:6px 0 0;color:#bba6ad;word-break:break-word;";
  detail.textContent = err instanceof Error ? err.message : String(err);
  box.append(title, detail);
  root.appendChild(box);
}

async function pushStatus() {
  try {
    const [raw, stored] = await Promise.all([
      chrome.runtime.sendMessage({ type: "get-status" }),
      chrome.storage.local.get("popupShortcutsOpen"),
    ]);
    sendHostEvent({
      kind: "popup_shortcuts",
      message: stored?.popupShortcutsOpen ? "1" : "0",
    });
    sendHostEvent({
      kind: "sync_status",
      sync_status: {
        has_poesessid: Boolean(raw?.has_poesessid),
        has_cf_clearance: Boolean(raw?.has_cf_clearance),
        host_ok: Boolean(raw?.host_ok),
        daemon_running: Boolean(raw?.daemon_running),
        host_error: raw?.host_error || "",
        last_sync_time: raw?.last_sync?.time || "",
        last_sync_error: raw?.last_sync?.error || "",
        daemon_notified: Boolean(raw?.last_sync?.daemon_notified),
      },
    });
  } catch (err) {
    sendHostEvent({
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

async function handleAction(action) {
  if (!action || typeof action !== "object") return;
  if (action.kind === "ready") {
    await pushStatus();
    return;
  }
  if (action.kind === "save_popup_shortcuts") {
    await chrome.storage.local.set({ popupShortcutsOpen: action.payload === "1" });
    return;
  }
  if (action.kind === "sync_now") {
    try {
      const res = await chrome.runtime.sendMessage({ type: "sync-now" });
      if (res && res.ok) {
        sendHostEvent({
          kind: "toast",
          message: res.daemon_notified ? "Synced & vein reloaded." : "Saved locally (mode 0600).",
        });
      } else {
        sendHostEvent({ kind: "error", message: (res && res.error) || "Sync failed" });
      }
      await pushStatus();
    } catch (err) {
      sendHostEvent({ kind: "error", message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  if (action.kind === "open_url" && action.url) {
    void chrome.runtime.sendMessage({ type: "open-tab", url: action.url });
  }
}

window.__bw_caps = {
  audio(bytes, sendReply) {
    replyToBlood = sendReply;
    flushEvents();
    try {
      const action = JSON.parse(decoder.decode(bytes));
      void handleAction(action);
    } catch {
      // Ignore malformed capability payloads.
    }
  },
};

try {
  const { bootIsland } = await import("./blood-boot-prod.min.js");
  const root = document.getElementById("vein-popup");
  if (!root) throw new Error("Missing #vein-popup root element");
  const handle = await bootIsland(root);
  if (!handle || root.getAttribute("data-bw-hydrated") !== "1") {
    throw new Error("Vein WASM failed to hydrate. Open chrome://extensions, click Reload on Vein (confirm v0.3.1), then refresh this page.");
  }
} catch (err) {
  showFatalError(err);
}
