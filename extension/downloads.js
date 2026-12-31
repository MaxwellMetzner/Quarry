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

export async function downloadBlob(file, filename, onProgress) {
  const url = URL.createObjectURL(file);
  try {
    return await downloadUrl(url, filename, onProgress);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function downloadUrl(url, filename, onProgress) {
  const id = await chrome.downloads.download({ url, filename, saveAs: false, conflictAction: "uniquify" });
  const timer = onProgress && setInterval(async () => {
    const [item] = await chrome.downloads.search({ id }).catch(() => []);
    if (item?.state === "in_progress") onProgress(item);
  }, 400);
  try { return await waitForDownload(id); }
  finally { clearInterval(timer); }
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
        reject(Object.assign(new Error("Chrome did not finish saving the file. Try sending it to Downloads again."),
          { code: delta.error?.current }));
      }
    };
    chrome.downloads.onChanged.addListener(listener);
    chrome.downloads.search({ id }).then(([current]) => {
      if (current?.state === "complete" || current?.state === "interrupted") {
        listener({ id, state: { current: current.state }, error: current.error && { current: current.error } });
      } else if (!current) {
        chrome.downloads.onChanged.removeListener(listener);
        reject(new Error("The Chrome download could not be found."));
      }
    }, error => {
      chrome.downloads.onChanged.removeListener(listener);
      reject(error);
    });
  });
  const [item] = await chrome.downloads.search({ id });
  if (!item) throw new Error("The completed Chrome download could not be found.");
  return item;
}
