import { lookupPlayer, syncLookup } from "./lookups.js";
import { responseCandidate } from "./catalog.js";
import { downloadFile, notifyDownloadComplete, recordDownload } from "./downloads.js";
import { installInFrames, runInFrames as inject } from "./frames.js";
import { registerImageActions, setImageMode } from "./images/actions.js";
import { lockKey } from "./sessions.js";
import { startPicker } from "./picker.js";
import { inspectorStyles } from "./inspector-styles.js";
import { inspectedVideo } from "./video-inspector.js";
import { watchFrame } from "./watch.js";

// The first release kept unopened extractor/quality previews in download history.
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason !== "update") return;
  const old = await chrome.storage.local.get(null);
  for (const [key, item] of Object.entries(old)) {
    if (!key.startsWith("job:") || item.state !== "new" || item.total) continue;
    await navigator.locks.request(lockKey(item.id), { ifAvailable: true }, async lock => {
      if (!lock) return;
      const current = (await chrome.storage.local.get(key))[key];
      if (current?.state !== "new" || current.total) return;
      await chrome.storage.session.set({ [key]: current });
      await chrome.storage.local.remove(key);
    });
  }
});

// Serialize changes for a tab. Chrome may suspend the worker between two responses.
const pending = new Map();
function update(tabId, action) {
  const key = "tab:" + tabId;
  const work = (pending.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
    const old = (await chrome.storage.session.get(key))[key] || {};
    const next = await action(old);
    if (next === undefined) return;
    if (next === null) await chrome.storage.session.remove(key);
    else await chrome.storage.session.set({ [key]: next });
    const badge = s => s?.watch ? String(s.watch.found.length || "…") : s?.imageMode ? "IMG" : s?.picker?.mode === "inspect" ? "VID" : "";
    if (badge(next) !== badge(old)) {
      await chrome.action.setBadgeText({ tabId, text: badge(next) }).catch(() => {});
    }
    return next;
  });
  pending.set(key, work);
  work.catch(error => console.warn("Could not update tab media", error.message))
    .finally(() => { if (pending.get(key) === work) pending.delete(key); });
  return work;
}

function addWatchResult(watch, url) {
  if (!watch || watch.baseline.includes(url) || watch.found.includes(url) || watch.found.length >= 80) return watch;
  return { ...watch, found: [...watch.found, url] };
}
async function installMode(tabId, func, token, documentIds) {
  const ids = await installInFrames(tabId, "frame-players.js", documentIds);
  const args = func === startPicker ? [token, await inspectorStyles()] : [token];
  await inject(tabId, func, args, ids);
}
const endPicker = () => globalThis.vidEoEndPick?.();
const endWatch = () => globalThis.vidEoStopWatch?.();
const popupUrl = chrome.runtime.getURL("popup.html");

async function toggleImages(tab, enabled) {
  if (!/^(https?|file):/.test(tab.url)) throw new Error("Open a website or local image page to inspect.");
  return update(tab.id, async s => {
    if (enabled === !!s.imageMode) return;
    const token = s.imageMode ? null : crypto.randomUUID();
    if (token && s.picker) await inject(tab.id, endPicker);
    await setImageMode(tab.id, token);
    await chrome.storage.local.set({ mediaView: "images" });
    return { ...s, imageMode: token, picker: null, view: "images" };
  });
}
registerImageActions(toggleImages);

async function showPickedPlayer(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || !(await chrome.windows.get(tab.windowId)).focused) return;
  try {
    await chrome.action.openPopup({ windowId: tab.windowId });
  } catch {
    // Unpacked extensions on Chrome 120–126 cannot open the toolbar popup.
    await chrome.windows.create({ type: "popup", focused: true, width: 450, height: 590,
      url: popupUrl + "#tab=" + tabId });
  }
}

chrome.webRequest.onResponseStarted.addListener(details => {
  if (details.tabId < 0) return;
  const item = responseCandidate(details);
  if (!item || item.url.length > 8192) return;
  update(details.tabId, state => {
    const rows = state.rows || [];
    const old = rows.find(r => r.documentId === details.documentId && r.url === item.url);
    const watch = addWatchResult(state.watch, item.url);
    const probe = state.probe?.documentId === details.documentId && details.timeStamp >= state.probe.start && details.timeStamp <= state.probe.end;
    if (old && old.size >= item.size && old.mime === item.mime && !probe && watch === state.watch) return;
    return { ...state, ...(watch && { watch }), rows: [...rows.filter(r => r !== old),
      { ...item, size: Math.max(item.size, old?.size || 0), documentId: details.documentId, observedAt: details.timeStamp }].slice(-80) };
  });
}, { urls: ["http://*/*", "https://*/*"], types: ["media", "xmlhttprequest", "other", "object"] }, ["responseHeaders"]);

chrome.webNavigation.onCommitted.addListener(d => {
  if (d.frameId === 0) update(d.tabId, () => ({ page: d.url }));
  else update(d.tabId, async state => {
    if (state.imageMode) await setImageMode(d.tabId, state.imageMode, [d.documentId]).catch(() => {});
    if (state.watch) await installMode(d.tabId, watchFrame, state.watch.token, [d.documentId]).catch(() => {});
    if (state.picker) await installMode(d.tabId, startPicker, state.picker, [d.documentId]).catch(() => {});
    if (state.selected?.frameId === d.frameId) return { ...state, selected: null, probe: null, lookup: null };
  });
});
function routeChanged(d) {
  if (d.frameId !== 0) {
    update(d.tabId, s => s.selected?.frameId === d.frameId ? { ...s, selected: null, probe: null, lookup: null } : undefined);
    return;
  }
  update(d.tabId, async state => {
    if (state.page === d.url) return;
    if (state.imageMode) await setImageMode(d.tabId, null).catch(() => {});
    if (state.picker || state.watch) await inject(d.tabId, () => {
      globalThis.vidEoEndPick?.(); globalThis.vidEoStopWatch?.();
    }).catch(() => {});
    return { page: d.url, since: d.timeStamp, rows: [] };
  });
}
chrome.webNavigation.onHistoryStateUpdated.addListener(routeChanged);
chrome.webNavigation.onReferenceFragmentUpdated.addListener(routeChanged);
chrome.tabs.onRemoved.addListener(id => update(id, () => null));

chrome.runtime.onMessage.addListener((m, sender, respond) => {
  const popup = sender.url?.split("#")[0] === popupUrl;
  const fromPage = sender.tab?.id >= 0 && sender.documentId && /^(https?|file):/.test(sender.url);
  if (!(popup && ["pick", "toggleVideoInspector", "clearPick", "probe", "armWatch", "stopWatch", "inspect", "syncLookup", "setView", "toggleImages"].includes(m.action)) &&
      !(fromPage && ["finishPick", "watchedSource", "imageInspectorClosed", "inspectVideoSources", "saveInspectedVideo"].includes(m.action))) return;
  const tabId = popup ? m.tabId : sender.tab.id;
  (async () => {
    if (m.action === "inspectVideoSources" || m.action === "saveInspectedVideo") {
      respond({ ok: true, ...await inspectedVideo(m, sender) });
      return;
    }
    if (m.action === "toggleImages") await toggleImages(await chrome.tabs.get(tabId), m.enabled);
    else if (m.action === "setView" && ["images", "videos"].includes(m.view)) {
      await chrome.storage.local.set({ mediaView: m.view });
      await update(tabId, async s => {
        if (m.view === "videos" && s.imageMode) {
          await setImageMode(tabId, null);
          return { ...s, imageMode: null, view: m.view };
        }
        if (m.view === "images" && s.picker) {
          await inject(tabId, endPicker);
          return { ...s, picker: null, view: m.view };
        }
        return { ...s, view: m.view };
      });
    } else if (m.action === "imageInspectorClosed") {
      await update(tabId, async s => {
        if (!s.imageMode || s.imageMode !== m.token) return;
        await setImageMode(tabId, null);
        return { ...s, imageMode: null };
      });
    } else if (m.action === "inspect") await lookupPlayer(m, update);
    else if (m.action === "syncLookup") await syncLookup(tabId, update);
    else if (["pick", "toggleVideoInspector", "armWatch"].includes(m.action)) {
      const token = crypto.randomUUID(), picking = m.action !== "armWatch";
      const picker = { token, mode: m.action === "toggleVideoInspector" ? "inspect" : "quick" };
      await update(tabId, async s => {
        if (m.action === "toggleVideoInspector") {
          const inspecting = s.picker?.mode === "inspect";
          if (m.enabled === false || (m.enabled === undefined && inspecting)) {
            if (!s.picker) return;
            await inject(tabId, endPicker);
            return { ...s, picker: null };
          }
          if (inspecting) return;
        }
        try {
          if (picking && s.imageMode) await setImageMode(tabId, null);
          await installMode(tabId, picking ? startPicker : watchFrame, picking ? picker : token);
        }
        catch (error) {
          await inject(tabId, picking ? endPicker : endWatch).catch(() => {});
          throw error;
        }
        if (picking) {
          await chrome.storage.local.set({ mediaView: "videos" });
          return { ...s, picker, imageMode: null, view: "videos" };
        }
        const baseline = [...new Set([...(s.rows || []).map(r => r.url), ...m.baseline])].slice(-500);
        return { ...s, watch: { token, found: [], baseline } };
      });
    } else if (m.action === "finishPick") {
      const saved = await update(tabId, async s => {
        if (!s.picker || (s.picker.token || s.picker) !== m.token) return;
        await inject(tabId, endPicker).catch(() => {});
        const selected = m.playerId ? { playerId: m.playerId, documentId: sender.documentId, frameId: sender.frameId, title: m.title } : s.selected;
        return { ...s, picker: null, selected, view: "videos", probe: null, lookup: m.playerId ? null : s.lookup };
      });
      if (saved && m.playerId) {
        await chrome.storage.local.set({ mediaView: "videos" });
        await showPickedPlayer(tabId);
      }
    } else if (m.action === "clearPick") {
      await update(tabId, async s => {
        await inject(tabId, endPicker).catch(() => {});
        return { ...s, selected: null, picker: null, probe: null, lookup: null };
      });
    } else if (m.action === "probe") {
      await update(tabId, s => s.selected ? { ...s, probe: { ...s.selected, start: Date.now(), end: Date.now() + 15000 } } : undefined);
    } else if (m.action === "stopWatch") {
      await update(tabId, async s => {
        await inject(tabId, endWatch).catch(() => {});
        return { ...s, watch: null };
      });
    } else if (typeof m.url === "string" && m.url.length <= 8192 && /^(?:https?:|blob:)/.test(m.url)) {
      await update(tabId, s => {
        if (s.watch?.token !== m.token) return;
        const watch = addWatchResult(s.watch, m.url);
        if (watch !== s.watch) return { ...s, watch };
      });
    }
    respond({ ok: true });
  })().catch(error => respond({ ok: false, message: error.message }));
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url?.split("#")[0] !== popupUrl || message.action !== "direct") return;
  (async () => {
    if (/^blob:https?:\/\//.test(message.url)) {
      const id = await chrome.downloads.download({ url: message.url, filename: message.filename, saveAs: false,
        conflictAction: "uniquify" });
      await recordDownload(id, { title: message.title, page: message.page });
    } else if (/^https?:\/\//.test(message.url)) {
      await downloadFile({ url: message.url, ...(message.filename && { filename: message.filename }) },
        { title: message.title, page: message.page });
    } else throw new Error("Invalid media address.");
    respond({ ok: true });
  })().catch(error => respond({ ok: false, message: error.message }));
  return true;
});

chrome.downloads.onCreated.addListener(async item => {
  const key = "blob:" + item.url;
  if (!item.url.startsWith("blob:")) return;
  const pending = (await chrome.storage.session.get(key))[key];
  if (!pending || Date.now() - pending.time >= 60000) return;
  await recordDownload(item.id, { title: pending.title || "", page: pending.page }, Date.parse(item.startTime));
  await chrome.storage.session.remove(key);
});
chrome.downloads.onErased.addListener(id => chrome.storage.local.remove("direct:" + id));
chrome.downloads.onChanged.addListener(async change => {
  if (change.state?.current !== "complete") return;
  const key = "direct:" + change.id;
  const record = (await chrome.storage.local.get(key))[key];
  if (!record) return;
  const [item] = await chrome.downloads.search({ id: change.id });
  await notifyDownloadComplete(item?.filename || record.title, String(change.id));
});
chrome.notifications.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL("history.html") });
});
