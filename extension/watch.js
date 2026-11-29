// Network discovery runs in the worker. This also catches object URLs and newly declared sources.
export function watchFrame(token) {
  globalThis.vidEoStopWatch?.();
  const seen = new Set();
  const observers = [];
  const listeners = new AbortController();
  function inspect(video, initial = false) {
    for (const url of [video.currentSrc, video.src, ...Array.from(video.querySelectorAll("source[src]"), s => s.src)]) {
      if (!/^(https?:|blob:)/.test(url) || seen.has(url)) continue;
      seen.add(url);
      if (!initial) chrome.runtime.sendMessage({ action: "watchedSource", token, url }).catch(() => {});
    }
  }
  for (const root of vidEoPlayers.roots()) {
    for (const video of root.querySelectorAll("video")) inspect(video, true);
    root.addEventListener("loadstart", e => { if (e.target.localName === "video") inspect(e.target); },
      { capture: true, signal: listeners.signal });
    const observer = new MutationObserver(records => {
      for (const r of records) {
        if (r.target.localName === "video") inspect(r.target);
        if (r.target.parentElement?.localName === "video") inspect(r.target.parentElement);
        for (const node of r.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.localName === "video") inspect(node);
          for (const v of node.querySelectorAll("video")) inspect(v);
        }
      }
    });
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
    observers.push(observer);
  }
  globalThis.vidEoStopWatch = () => {
    listeners.abort();
    observers.forEach(o => o.disconnect());
    delete globalThis.vidEoStopWatch;
  };
}
