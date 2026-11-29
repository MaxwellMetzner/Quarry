// Address the same documents after injection, even if a frame navigates in between.
export async function installInFrames(tabId, file, documentIds) {
  const target = documentIds ? { tabId, documentIds } : { tabId, allFrames: true };
  const frames = await chrome.scripting.executeScript({ target, files: [file], injectImmediately: true });
  return frames.map(f => f.documentId);
}

export function runInFrames(tabId, func, args = [], documentIds) {
  const target = documentIds ? { tabId, documentIds } : { tabId, allFrames: true };
  return chrome.scripting.executeScript({ target, func, args, injectImmediately: true });
}
