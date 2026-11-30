import { scanFrame } from "./discovery.js";
import { rankedCandidates } from "./catalog.js";
import { installInFrames, runInFrames } from "./frames.js";

export async function scanTab(tabId, { probeBlobs = true, selected = null, signal } = {}) {
  const ids = selected ? [selected.documentId] : await installInFrames(tabId, "frame-players.js");
  const key = "tab:" + tabId;
  const state = (await chrome.storage.session.get(key))[key] || {};
  signal?.throwIfAborted();
  if (selected && (!selected.documentId || !selected.playerId ||
      state.selected?.documentId !== selected.documentId || state.selected?.playerId !== selected.playerId)) {
    throw new Error("The selected player changed. Select it again or choose Scan page.");
  }
  const results = await runInFrames(tabId, scanFrame, [state.since || 0, probeBlobs, selected?.playerId || null], ids);
  signal?.throwIfAborted();
  if (selected && (!results[0]?.result || results[0].result.missing)) {
    throw new Error("The selected player left the page. Select it again or choose Scan page.");
  }
  const rows = results.flatMap(f => (f.result?.rows || []).map(row => ({ ...row, documentId: f.documentId, frameUrl: f.result.url })));
  const declared = selected && new Set(rows.map(row => row.url));
  const probe = state.probe;
  rows.push(...(state.rows || []).filter(row => ids.includes(row.documentId) && (!selected || declared.has(row.url) ||
    (probe?.documentId === selected.documentId && probe.playerId === selected.playerId &&
      row.observedAt >= probe.start && row.observedAt <= probe.end))));
  if (state.selected && !ids.includes(state.selected.documentId)) {
    state.selected = null;
    state.probe = null;
  }
  return { items: rankedCandidates(rows), state };
}
