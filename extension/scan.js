import { scanFrame } from "./discovery.js";
import { rankedCandidates } from "./catalog.js";

export async function scanTab(tabId, { probeBlobs = true } = {}) {
  const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, injectImmediately: true, files: ["frame-players.js"] });
  const ids = frames.map(f => f.documentId);
  const key = "tab:" + tabId;
  const state = (await chrome.storage.session.get(key))[key] || {};
  const results = await chrome.scripting.executeScript({ target: { tabId, documentIds: ids },
    injectImmediately: true, func: scanFrame, args: [state.since || 0, probeBlobs] });
  const rows = results.flatMap(f => (f.result?.rows || []).map(row => ({ ...row, documentId: f.documentId, frameUrl: f.result.url })));
  rows.push(...(state.rows || []).filter(row => ids.includes(row.documentId)));
  if (state.selected && !ids.includes(state.selected.documentId)) {
    state.selected = null;
    state.probe = null;
  }
  return { items: rankedCandidates(rows), state };
}
