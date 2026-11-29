import { scanFrame } from "./discovery.js";
import { rankedCandidates } from "./catalog.js";
import { installInFrames, runInFrames } from "./frames.js";

export async function scanTab(tabId, { probeBlobs = true } = {}) {
  const ids = await installInFrames(tabId, "frame-players.js");
  const key = "tab:" + tabId;
  const state = (await chrome.storage.session.get(key))[key] || {};
  const results = await runInFrames(tabId, scanFrame, [state.since || 0, probeBlobs], ids);
  const rows = results.flatMap(f => (f.result?.rows || []).map(row => ({ ...row, documentId: f.documentId, frameUrl: f.result.url })));
  rows.push(...(state.rows || []).filter(row => ids.includes(row.documentId)));
  if (state.selected && !ids.includes(state.selected.documentId)) {
    state.selected = null;
    state.probe = null;
  }
  return { items: rankedCandidates(rows), state };
}
