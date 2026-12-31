import { sourcePage } from "./catalog.js";
import { checkMedia } from "./media-headers.js";

export function recordDownload(id, { title, page, mediaType = "video", format }, created = Date.now()) {
  return chrome.storage.local.set({ ["direct:" + id]: {
    id, kind: "direct", created, title: String(title || "").slice(0, 200), mediaType, ...(format && { format }),
    page: sourcePage(page?.url, page?.title)
  } });
}

export async function downloadFile(options, details) {
  const { error } = await checkMedia(options.url, details.mediaType || "video");
  if (error) throw new Error(error);
  const id = await chrome.downloads.download({ ...options, conflictAction: "uniquify" });
  await recordDownload(id, details);
  return id;
}
