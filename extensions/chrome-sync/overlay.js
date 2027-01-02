const decoder = new TextDecoder();
const params = new URLSearchParams(window.location.search);
const CHANNEL_NONCE = params.get("nonce") || "";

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

function postToHost(msg) {
  window.parent.postMessage({ source: "vein-ext-overlay", nonce: CHANNEL_NONCE, ...msg }, "*");
}

function showFatalError(err) {
  const root = document.getElementById("vein-sidebar");
  if (!root) return;
  root.innerHTML = "";
  const box = document.createElement("div");
  box.style.cssText =
    "margin:18px;padding:14px;border:1px solid #ff3b52;border-radius:10px;background:#171014;color:#f4ecee;font:12px/1.45 Inter,system-ui,sans-serif;";
  const title = document.createElement("strong");
  title.style.color = "#ff3b52";
  title.textContent = "Vein overlay failed to start";
  const detail = document.createElement("p");
  detail.style.cssText = "margin:8px 0 0;color:#bba6ad;word-break:break-word;";
  detail.textContent = err instanceof Error ? err.message : String(err);
  box.append(title, detail);
  root.appendChild(box);
}

function triggerRestoreFile() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,.txt";
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      sendHostEvent({ kind: "import_backup_text", import_payload: text });
    } catch (err) {
      sendHostEvent({ kind: "error", message: err instanceof Error ? err.message : "Failed to read backup file" });
    }
  });
  input.click();
}

function downloadBackupFile(filename, payload) {
  try {
    const blob = new Blob([payload || "{}"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename || "vein-trade-backup.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    sendHostEvent({ kind: "error", message: err instanceof Error ? err.message : "Backup download failed" });
  }
}

window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.source !== "vein-ext-host" || data.nonce !== CHANNEL_NONCE) return;
  if (data.type === "host-event" && data.event) {
    sendHostEvent(data.event);
  }
});

window.__bw_caps = {
  audio(bytes, sendReply) {
    replyToBlood = sendReply;
    flushEvents();
    try {
      const action = JSON.parse(decoder.decode(bytes));
      if (action.kind === "ready") {
        postToHost({ type: "overlay-ready" });
      } else if (action.kind === "trigger_restore_file") {
        triggerRestoreFile();
      } else if (action.kind === "download_backup_file") {
        downloadBackupFile(action.filename, action.payload);
      } else {
        postToHost({ type: "blood-action", action });
      }
    } catch {
      // Ignore malformed capability payloads.
    }
  },
};

// Trade card modifier clicks: left = current tab, Ctrl/Cmd/middle = background tab, Shift = new window.
function handleTradeOpen(event) {
  const target = event.target;
  if (target?.closest?.("button, input, textarea, a, .trade-actions-menu, .action-menu-dropdown, [data-no-card-open]")) {
    return;
  }
  const card = target?.closest?.("[data-trade-card]");
  if (!card) return;
  const folderId = card.getAttribute("data-folder-id");
  const tradeId = card.getAttribute("data-trade-id");
  if (!folderId || !tradeId) return;
  if (event.type === "auxclick" && event.button !== 1) return;
  event.preventDefault();
  const mode = event.type === "auxclick" || event.ctrlKey || event.metaKey
    ? "bg"
    : event.shiftKey
      ? "window"
      : "current";
  sendHostEvent({
    kind: "open_bookmark_mod",
    folder_id: folderId,
    source_id: tradeId,
    open_mode: mode,
  });
}

document.addEventListener("click", handleTradeOpen);
document.addEventListener("auxclick", handleTradeOpen);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    sendHostEvent({ kind: "escape_key" });
    return;
  }
  if (event.key === "Enter" && event.target?.matches?.("[data-inline-submit]")) {
    event.preventDefault();
    sendHostEvent({ kind: "inline_submit" });
  }
});

// Native HTML5 drag-and-drop for folders, categories, and bookmarks.
let dragState = null;

function clearDragHighlights() {
  document.querySelectorAll(".vein-drag-over").forEach((el) => el.classList.remove("vein-drag-over"));
}

document.addEventListener("dragstart", (event) => {
  const bm = event.target.closest?.("[data-drag-bm]");
  if (bm) {
    dragState = {
      type: "bm",
      id: bm.getAttribute("data-drag-bm"),
      folderId: bm.getAttribute("data-drag-folder-id"),
    };
    event.dataTransfer?.setData("text/plain", dragState.id || "");
    return;
  }
  const cat = event.target.closest?.("[data-drag-category]");
  if (cat) {
    dragState = {
      type: "cat",
      id: cat.getAttribute("data-drag-category"),
      folderId: cat.getAttribute("data-drag-folder-id"),
    };
    event.dataTransfer?.setData("text/plain", dragState.id || "");
    return;
  }
  const fld = event.target.closest?.("[data-drag-folder]");
  if (fld) {
    dragState = { type: "folder", id: fld.getAttribute("data-drag-folder") };
    event.dataTransfer?.setData("text/plain", dragState.id || "");
  }
});

document.addEventListener("dragover", (event) => {
  if (!dragState) return;
  const target = event.target.closest?.("[data-drag-bm], [data-drag-category], [data-drag-folder]");
  if (!target) return;
  event.preventDefault();
  clearDragHighlights();
  target.classList.add("vein-drag-over");
});

document.addEventListener("dragend", () => {
  dragState = null;
  clearDragHighlights();
});

document.addEventListener("drop", (event) => {
  clearDragHighlights();
  if (!dragState) return;
  const bmTarget = event.target.closest?.("[data-drag-bm]");
  const catTarget = event.target.closest?.("[data-drag-category]");
  const fldTarget = event.target.closest?.("[data-drag-folder]");
  event.preventDefault();

  if (dragState.type === "folder" && fldTarget) {
    const targetId = fldTarget.getAttribute("data-drag-folder");
    if (targetId && targetId !== dragState.id) {
      sendHostEvent({ kind: "reorder_folder", source_id: dragState.id, target_id: targetId });
    }
  } else if (dragState.type === "cat" && catTarget) {
    const targetId = catTarget.getAttribute("data-drag-category");
    const targetFolderId = catTarget.getAttribute("data-drag-folder-id");
    if (targetId && targetFolderId === dragState.folderId && targetId !== dragState.id) {
      sendHostEvent({
        kind: "reorder_category",
        folder_id: dragState.folderId,
        source_id: dragState.id,
        target_id: targetId,
      });
    }
  } else if (dragState.type === "bm" && catTarget) {
    const targetCatId = catTarget.getAttribute("data-drag-category") || "";
    const targetFolderId = catTarget.getAttribute("data-drag-folder-id");
    if (targetFolderId === dragState.folderId) {
      sendHostEvent({
        kind: "move_bookmark_to_category",
        folder_id: dragState.folderId,
        source_id: dragState.id,
        target_category_id: targetCatId,
      });
    }
  } else if (dragState.type === "bm" && bmTarget) {
    const targetId = bmTarget.getAttribute("data-drag-bm");
    const targetFolderId = bmTarget.getAttribute("data-drag-folder-id");
    if (targetFolderId && targetFolderId !== dragState.folderId) {
      sendHostEvent({
        kind: "move_bookmark_to_folder",
        folder_id: dragState.folderId,
        target_folder_id: targetFolderId,
        source_id: dragState.id,
      });
    } else if (targetId && targetId !== dragState.id) {
      sendHostEvent({
        kind: "reorder_bookmark",
        folder_id: dragState.folderId,
        source_id: dragState.id,
        target_id: targetId,
      });
    }
  } else if (dragState.type === "bm" && fldTarget) {
    const targetFolderId = fldTarget.getAttribute("data-drag-folder");
    if (targetFolderId && targetFolderId !== dragState.folderId) {
      sendHostEvent({
        kind: "move_bookmark_to_folder",
        folder_id: dragState.folderId,
        target_folder_id: targetFolderId,
        source_id: dragState.id,
      });
    }
  }
  dragState = null;
});

try {
  const { bootIsland } = await import("./blood-boot-prod.min.js");
  const root = document.getElementById("vein-sidebar");
  if (!root) throw new Error("Missing #vein-sidebar root element");
  const handle = await bootIsland(root);
  if (!handle || root.getAttribute("data-bw-hydrated") !== "1") {
    throw new Error("Vein WASM failed to hydrate. Open chrome://extensions, click Reload on Vein (confirm v0.3.1), then refresh this page.");
  }
} catch (err) {
  showFatalError(err);
}
