import { fileExtension, formatBytes, formatDuration, mediaType, rankedCandidates, videoFilename } from "./catalog.js";
import { downloadFile } from "./downloads.js";
import { runInFrames } from "./frames.js";

export async function inspectedVideo(message, sender) {
  const tabId = sender.tab.id, key = "tab:" + tabId;
  const state = (await chrome.storage.session.get(key))[key];
  if (state?.picker?.mode !== "inspect" || state.picker.token !== message.token) throw new Error("Select the player again.");
  const [frame] = await runInFrames(tabId, token => globalThis.frameHarborPinnedVideo?.(token), [message.token], [sender.documentId]);
  const info = frame?.result;
  if (!info || info.playerId !== message.playerId) throw new Error("The player changed. Select it again.");
  const declared = info.rows.filter(row => /^(https?:\/\/|blob:)/.test(row.url) && row.url.length <= 8192);
  const urls = new Set(declared.map(row => row.url));
  const observed = (state.rows || []).filter(row => row.documentId === sender.documentId && urls.has(row.url));
  const options = rankedCandidates([...observed, ...declared.map(row => ({ ...row, source: "Player", documentId: sender.documentId }))]);
  const downloadable = item => item.kind === "file" && mediaType(item.url, item.mime) === "file";
  if (message.action === "saveInspectedVideo") {
    const item = options.find(o => o.url === message.url && downloadable(o));
    if (!item) throw new Error("This source changed. Open download options to scan again.");
    await downloadFile({ url: item.url, ...(fileExtension(item) && { filename: videoFilename(item, info.title) }) },
      { title: info.title, page: { url: sender.tab.url, title: sender.tab.title } });
    return {};
  }
  return { duration: formatDuration(info.duration), sources: options.map(item => ({
    url: item.url, downloadable: downloadable(item),
    label: [item.height && item.height + "p", fileExtension(item).toUpperCase() || ({ blob: "Player stream", hls: "HLS", dash: "DASH" })[item.kind],
      formatBytes(item.size), new URL(item.url).hostname].filter(Boolean).join(" · ") || "Player source"
  })) };
}
