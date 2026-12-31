import { safeName, sourcePage } from "./catalog.js";
import { checkMedia } from "./media-headers.js";

export async function recordDownload(id, { title, page, mediaType = "video", format }, created = Date.now()) {
  await chrome.storage.local.set({ ["direct:" + id]: {
    id, kind: "direct", created, title: String(title || "").slice(0, 200), mediaType, ...(format && { format }),
    page: sourcePage(page?.url, page?.title)
  } });
  if (!chrome.downloads?.search || !chrome.notifications) return;
  const [item] = await chrome.downloads.search({ id });
  if (item?.state === "complete") await notifyDownloadComplete(item.filename || title, String(id));
}

export async function downloadFile(options, details) {
  const { error, extension } = await checkMedia(options.url, details.mediaType || "video");
  if (error) throw new Error(error);
  const filename = options.filename || safeName(details.title);
  const suggested = extension && !filename.toLowerCase().endsWith("." + extension) ? filename + "." + extension : filename;
  const id = await chrome.downloads.download({ ...options, filename: suggested, saveAs: false, conflictAction: "uniquify" });
  await recordDownload(id, details);
  return id;
}

export async function downloadBlob(file, filename, details) {
  const url = URL.createObjectURL(file);
  try {
    const id = await chrome.downloads.download({ url, filename, saveAs: false, conflictAction: "uniquify" });
    await recordDownload(id, details);
    await waitForDownload(id);
    return id;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function notifyDownloadComplete(filename, token = crypto.randomUUID()) {
  const name = String(filename || "Video").split(/[/\\]/).pop();
  await chrome.notifications.create("quarry-complete-" + token, {
    type: "basic", iconUrl: chrome.runtime.getURL("icons/128.png"),
    title: "Download complete", message: name, contextMessage: "Saved to Downloads"
  });
}

async function waitForDownload(id) {
  await new Promise((resolve, reject) => {
    const listener = delta => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === "complete") {
        chrome.downloads.onChanged.removeListener(listener);
        resolve();
      } else if (delta.state.current === "interrupted") {
        chrome.downloads.onChanged.removeListener(listener);
        reject(new Error("Chrome interrupted the download."));
      }
    };
    chrome.downloads.onChanged.addListener(listener);
    chrome.downloads.search({ id }).then(([current]) => {
      if (current?.state === "complete" || current?.state === "interrupted") {
        listener({ id, state: { current: current.state } });
      }
    }, error => {
      chrome.downloads.onChanged.removeListener(listener);
      reject(error);
    });
  });
}
