// Shared by isolated-world injections in this document. Element IDs never enter the page DOM.
globalThis.vidEoPlayers ??= (() => {
  const ids = new WeakMap();
  let picked;
  let nextId = 0;
  const container = '[data-player],.video-js,.jwplayer,[class*="video-player" i],[class*="videoplayer" i],[class~="player" i]';
  function roots() {
    const result = [document];
    let budget = 12000;
    for (const root of result) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      while (budget > 0 && walker.nextNode()) {
        budget--;
        if (walker.currentNode.shadowRoot) result.push(walker.currentNode.shadowRoot);
      }
    }
    return result;
  }
  function isPlay(el) {
    if (!el.matches('button,[role="button"],input[type="button"]') || el.disabled || el.form ||
        el.closest('a[href],form,[inert],[aria-disabled="true"]')) return false;
    const label = (el.getAttribute("aria-label") || el.title || el.value || el.textContent || "").trim().replace(/\s+/g, " ");
    return /^(?:(?:play|watch|start)(?: the)? video|play(?: movie)?)(?:\s*\(k\))?$/i.test(label) &&
      (/video/i.test(label) || Boolean(el.closest(container) || el.parentElement?.querySelector("video")));
  }
  function anchor(el) {
    const wrapper = el.closest(container);
    if (wrapper && wrapper.querySelectorAll("video").length <= 1) return wrapper;
    const parent = el.parentElement;
    if (parent && !parent.matches("html,body") && parent.children.length <= 8 && parent.querySelectorAll("video").length <= 1 &&
        (ids.has(parent) || [...parent.children].filter(isPlay).length === 1)) return parent;
    if (el.localName === "video") return el;
    const siblings = el.parentElement?.querySelectorAll("video");
    return siblings?.length === 1 ? siblings[0] : el;
  }
  function id(el) {
    const player = ids.has(el) ? el : anchor(el);
    if (!ids.has(player)) ids.set(player, String(++nextId));
    return ids.get(player);
  }
  function hit(path, x, y) {
    for (const el of path) {
      if (!(el instanceof Element)) continue;
      if (el.localName === "video" || isPlay(el)) {
        const player = anchor(el);
        if (!ids.has(player)) ids.set(player, String(++nextId));
        return player;
      }
      if (el.matches(container)) {
        const videos = el.querySelectorAll("video");
        if (videos.length === 1 || (!videos.length && [...el.querySelectorAll('button,[role="button"]')].some(isPlay))) return el;
      }
      // Controls or posters can sit in a sibling layer above a video.
      if (!el.matches("body,html") && el.children.length <= 12) {
        const videos = el.querySelectorAll(":scope > video");
        if (videos.length === 1) {
          const r = videos[0].getBoundingClientRect();
          if (x >= r.left && y >= r.top && x <= r.right && y <= r.bottom) return anchor(videos[0]);
        }
      }
    }
    return null;
  }
  function sources(video) {
    if (!video) return [];
    const current = video.currentSrc || video.src;
    const rows = [];
    if (current) rows.push({ url: current, width: video.videoWidth, height: video.videoHeight, current: true });
    for (const node of video.querySelectorAll("source[src]")) {
      const label = node.getAttribute("size") || node.getAttribute("res") || node.getAttribute("label") || "";
      rows.push({ url: node.src, height: Number(label.match(/^\d{2,4}(?=p?$)/i)?.[0]) || 0, mime: node.type, current: node.src === current });
    }
    return rows;
  }
  function rememberPick(player) {
    picked = new WeakRef(player);
    return id(player);
  }
  function pickedPlayer(playerId) {
    const el = picked?.deref();
    return el?.isConnected && id(el) === playerId ? el : null;
  }
  return { roots, isPlay, id, hit, sources, rememberPick, pickedPlayer };
})();
void 0;
