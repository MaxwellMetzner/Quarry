const host = "org.video.downloader";
const live = new Map();

// A native port keeps an MV3 worker alive independently of the action popup.
function inspect(run, url, cookies) {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(host);
    run.port = port;
    const timeout = setTimeout(() => finish(null, "The lookup timed out. Try again."), 120000);
    function finish(reply, error) {
      clearTimeout(timeout);
      if (run.port !== port) return;
      run.port = null;
      port.disconnect();
      if (error) reject(new Error(error)); else resolve(reply);
    }
    port.onMessage.addListener(reply => finish(reply));
    port.onDisconnect.addListener(() => finish(null, chrome.runtime.lastError?.message || "The helper disconnected."));
    run.cancel = () => finish(null, "Lookup canceled.");
    port.postMessage({ action: "inspect", url, ...(cookies && { cookies }) });
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "session") return;
  for (const [tabId, run] of live) {
    const change = changes["tab:" + tabId];
    if (change && change.oldValue?.lookup?.id === run.id && change.newValue?.lookup?.id !== run.id) {
      run.canceled = true;
      run.cancel?.();
    }
  }
});

export async function syncLookup(tabId, update) {
  return update(tabId, async s => {
    if (s.selected?.frameId > 0) {
      const frame = await chrome.webNavigation.getFrame({ tabId, frameId: s.selected.frameId }).catch(() => null);
      if (frame?.documentId !== s.selected.documentId) return { ...s, selected: null, probe: null, lookup: null };
    }
    if (s.lookup?.status === "running" && live.get(tabId)?.id !== s.lookup.id) {
      return { ...s, lookup: { ...s.lookup, status: "error", message: "The helper was interrupted. Try the lookup again." } };
    }
  });
}

export async function lookupPlayer(m, update) {
  const tab = await chrome.tabs.get(m.tabId);
  if (tab.url !== m.page || !/^https?:\/\//.test(tab.url)) throw new Error("The page changed. Scan again.");
  const run = { id: crypto.randomUUID() };
  const saved = await update(tab.id, async s => {
    const selected = s.selected;
    if ((s.page && s.page !== tab.url) || (selected?.documentId || "") !== m.documentId ||
        (selected?.playerId || "") !== m.playerId) throw new Error("The player changed. Scan again.");
    if (s.lookup?.status === "running" && live.get(tab.id)?.id === s.lookup.id) return;
    let url = tab.url;
    if (selected?.frameId > 0) {
      const frame = await chrome.webNavigation.getFrame({ tabId: tab.id, frameId: selected.frameId });
      if (frame?.documentId !== selected.documentId) throw new Error("The embedded player changed. Pick it again.");
      if (/^https?:\/\//.test(frame.url)) url = frame.url;
    }
    if (m.cookies) {
      if (s.lookup?.id !== m.retryId || s.lookup.status !== "auth_required" ||
          new URL(s.lookup.url).origin !== new URL(tab.url).origin) throw new Error("Scan the signed-in source page again.");
      url = s.lookup.url;
    }
    live.set(tab.id, run);
    return { ...s, lookup: { id: run.id, status: "running", url, page: tab.url,
      selected: selected || null, scope: m.cookies ? s.lookup.scope : url === tab.url ? "page" : "embed" } };
  });
  if (!saved) return;
  const lookup = saved.lookup;
  try {
    let video = await inspect(run, lookup.url, m.cookies);
    if (video?.type === "error" && lookup.scope === "embed" && !m.cookies && !run.canceled) {
      lookup.url = tab.url;
      lookup.scope = "page";
      video = await inspect(run, lookup.url);
    }
    // A generic page extractor can return its first video on a multi-player page.
    // If the page result cannot be linked to the pick, inspect its declared source directly.
    if (lookup.selected && (lookup.scope === "page" || m.multiplePlayers) && !m.cookies && !run.canceled &&
        /^https?:\/\//.test(m.mediaUrl || "") && m.mediaUrl !== lookup.url &&
        video?.type !== "auth_required" && video?.directUrl !== m.mediaUrl &&
        !video?.sourceHashes?.some(h => m.mediaHashes?.includes(h))) {
      const specific = await inspect(run, m.mediaUrl);
      if (specific?.type === "video" || specific?.type === "auth_required" || video?.type !== "video") {
        video = specific;
        lookup.url = m.mediaUrl;
        lookup.scope = "media";
      }
    }
    if (video?.type === "video") Object.assign(lookup, { status: "done", video });
    else Object.assign(lookup, { status: video?.type === "auth_required" ? "auth_required" : "error",
      message: video?.message || "Update the FrameHarbor helper to look up this video." });
  } catch (error) {
    Object.assign(lookup, { status: "error", message: error.message });
  } finally {
    try { await update(tab.id, s => s.lookup?.id === run.id ? { ...s, lookup } : undefined); }
    finally { if (live.get(tab.id) === run) live.delete(tab.id); }
  }
}
