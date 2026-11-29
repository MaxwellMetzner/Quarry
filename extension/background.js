import { responseCandidate, sourcePage } from "./catalog.js";
import { lockKey } from "./sessions.js";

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
  const work = (pending.get(key) || Promise.resolve()).then(async () => {
    const old = (await chrome.storage.session.get(key))[key] || {};
    const next = action(old);
    if (next === null) await chrome.storage.session.remove(key);
    else if (next) await chrome.storage.session.set({ [key]: next });
  }).catch(error => console.warn("Could not update the tab's media list", error.message));
  pending.set(key, work);
  work.finally(() => { if (pending.get(key) === work) pending.delete(key); });
}

chrome.webRequest.onResponseStarted.addListener(details => {
  if (details.tabId < 0) return;
  const item = responseCandidate(details);
  if (!item || item.url.length > 8192) return;
  update(details.tabId, state => {
    const rows = state.rows || [];
    const old = rows.find(r => r.documentId === details.documentId && r.url === item.url);
    if (old && old.size >= item.size && old.mime === item.mime) return;
    return { ...state, rows: [...rows.filter(r => r !== old), { ...item, documentId: details.documentId }].slice(-80) };
  });
}, { urls: ["http://*/*", "https://*/*"], types: ["media", "xmlhttprequest", "other", "object"] }, ["responseHeaders"]);

chrome.webNavigation.onCommitted.addListener(d => {
  if (d.frameId === 0) update(d.tabId, () => ({ page: d.url.split("#")[0] }));
});
chrome.webNavigation.onHistoryStateUpdated.addListener(d => {
  if (d.frameId !== 0) return;
  update(d.tabId, state => {
    const url = d.url.split("#")[0];
    if (state.page === url) return;
    return { page: url, since: d.timeStamp, rows: [] };
  });
});
chrome.tabs.onRemoved.addListener(id => update(id, () => null));

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL("popup.html") || message.action !== "direct") return;
  (async () => {
    if (!/^https?:\/\//.test(message.url)) throw new Error("Invalid media address.");
    const id = await chrome.downloads.download({ url: message.url, ...(message.filename && { filename: message.filename }),
      conflictAction: "uniquify" });
    await chrome.storage.local.set({ ["direct:" + id]: { id, created: Date.now(), title: message.title, kind: "direct",
      page: sourcePage(message.page?.url, message.page?.title) } });
    respond({ ok: true });
  })().catch(error => respond({ ok: false, message: error.message }));
  return true;
});

chrome.downloads.onCreated.addListener(async item => {
  const key = "blob:" + item.url;
  if (!item.url.startsWith("blob:")) return;
  const pending = (await chrome.storage.session.get(key))[key];
  if (!pending || Date.now() - pending.time >= 60000) return;
  await chrome.storage.local.set({ ["direct:" + item.id]: { id: item.id, created: Date.parse(item.startTime),
    title: pending.title || "", kind: "direct", page: pending.page } });
  await chrome.storage.session.remove(key);
});
chrome.downloads.onErased.addListener(id => chrome.storage.local.remove("direct:" + id));
